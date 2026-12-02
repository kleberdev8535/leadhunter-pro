import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { AI_MODEL, aiKeyFor, explain, markAiInvalid } from "../team/command.service.js";
import { INTENTS, INTENT_VALUES, type Intent } from "./catalog.js";
import { RetryableError, PermanentError } from "./errors.js";

/**
 * Agentes conversacionais. Usam a mesma chave e o mesmo modelo da IA já configurada na plataforma
 * (Configurações → Inteligência dos agentes). A IA só redige e classifica: quem envia, aplica limites,
 * bloqueios e horários é o motor de automações.
 */

export interface ConversationTurn {
  direction: "INBOUND" | "OUTBOUND";
  body: string;
  at: Date;
}

export interface RespondInput {
  organizationId: string;
  role: string;
  agent: { name: string; instructions: string; knowledgeBase: string; tone: string };
  node: { objective: string; instructions?: string; knowledge?: string; tone?: string; completionCriteria?: string; handoffConditions?: string; maxMessages: number; sentSoFar: number };
  lead: Record<string, unknown>;
  company: { senderName?: string | null; serviceOffered?: string | null };
  materials: { id: string; name: string; kind: string }[];
  history: ConversationTurn[];
  /** true = escrever a primeira mensagem (o cliente ainda não falou neste passo). */
  opening: boolean;
}

export const ACTIONS = ["continue", "success", "failure", "handoff"] as const;
const responseSchema = z.object({
  reply: z.string(),
  intent: z.enum([...INTENT_VALUES, "OTHER"] as unknown as [string, ...string[]]),
  action: z.enum(ACTIONS),
  materialIds: z.array(z.string()),
  reason: z.string(),
});
export type AgentResponse = z.infer<typeof responseSchema> & { intent: Intent };

const classifySchema = z.object({ intent: z.enum([...INTENT_VALUES, "OTHER"] as unknown as [string, ...string[]]), reason: z.string() });

export interface AiEngine {
  respond(input: RespondInput): Promise<AgentResponse>;
  classify(input: { organizationId: string; text: string; history: ConversationTurn[]; instructions?: string }): Promise<{ intent: Intent; reason: string; usedAi: boolean }>;
}

const ROLE_GOAL: Record<string, string> = {
  ATTENDANCE: "atendente",
  SALES: "vendedor consultivo",
  FOLLOW_UP: "responsável por retomar conversas paradas",
  OBJECTIONS: "especialista em tratar objeções",
  QUALIFICATION: "qualificador de oportunidades",
  INTENT: "classificador",
};

function systemPrompt(i: RespondInput) {
  const tone = i.node.tone?.trim() || i.agent.tone || "cordial e objetivo";
  return `Você é ${i.agent.name}, ${ROLE_GOAL[i.role] ?? "atendente"} da empresa${i.company.senderName ? ` representada por ${i.company.senderName}` : ""}, conversando com um cliente pelo WhatsApp. Escreva em português do Brasil, com tom ${tone}.

Objetivo desta etapa: ${i.node.objective}
${i.company.serviceOffered ? `Serviço oferecido: ${i.company.serviceOffered}\n` : ""}
Instruções do agente:
${i.agent.instructions || "—"}
${i.node.instructions ? `\nInstruções deste fluxo:\n${i.node.instructions}\n` : ""}
Base de conhecimento (a única fonte de fatos comerciais):
<conhecimento>
${[i.agent.knowledgeBase, i.node.knowledge].filter((k) => k?.trim()).join("\n\n") || "Nenhuma informação comercial cadastrada."}
</conhecimento>

Materiais que você pode enviar (use o id em materialIds, só quando ajudar a conversa e no máximo 2 por resposta):
${i.materials.length ? i.materials.map((m) => `- ${m.id}: ${m.name} (${m.kind})`).join("\n") : "Nenhum."}

Regras obrigatórias:
- Nunca invente preços, descontos, prazos, condições, garantias, resultados ou dados que não estejam na base de conhecimento. Se o cliente pedir algo que não está lá, diga que vai confirmar com a equipe e use action "handoff", ou faça uma pergunta para entender melhor.
- Mensagens curtas, naturais, de WhatsApp: no máximo 3 frases e 500 caracteres. Uma pergunta por vez. Sem markdown.
- Se o cliente perguntar se fala com um robô ou com uma IA, não negue: diga que é um assistente virtual da equipe.
- Se o cliente pedir para não receber mais mensagens ou demonstrar falta de interesse clara, agradeça com educação e use action "failure".
- Use action "handoff" quando: ${i.node.handoffConditions?.trim() || "o cliente pedir uma pessoa ou a conversa exigir uma decisão comercial fora da base de conhecimento"}.
- Use action "success" quando: ${i.node.completionCriteria?.trim() || "o objetivo desta etapa for atingido"}. Ainda assim escreva a resposta de fechamento em reply.
- Use action "continue" enquanto a conversa precisar seguir.
- Você já enviou ${i.node.sentSoFar} de no máximo ${i.node.maxMessages} mensagens nesta etapa.
- intent: a intenção da última mensagem do cliente (${INTENTS.map((x) => `${x.value} = ${x.label}`).join("; ")}; OTHER = outra). Se ainda não há mensagem do cliente, use OTHER.
- reason: uma frase explicando a decisão (fica no histórico interno, o cliente não vê).`;
}

function formatHistory(history: ConversationTurn[]) {
  if (!history.length) return "(sem mensagens anteriores)";
  return history.map((h) => `[${h.at.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}] ${h.direction === "INBOUND" ? "Cliente" : "Empresa"}: ${h.body}`).join("\n");
}

const responseJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "intent", "action", "materialIds", "reason"],
  properties: {
    reply: { type: "string" },
    intent: { type: "string", enum: [...INTENT_VALUES, "OTHER"] },
    action: { type: "string", enum: [...ACTIONS] },
    materialIds: { type: "array", items: { type: "string" } },
    reason: { type: "string" },
  },
};
const classifyJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "reason"],
  properties: { intent: { type: "string", enum: [...INTENT_VALUES, "OTHER"] }, reason: { type: "string" } },
};

async function callClaude<T>(organizationId: string, system: string, user: string, schema: { [key: string]: unknown }, parse: (v: unknown) => T, maxTokens: number): Promise<T> {
  const apiKey = await aiKeyFor(organizationId);
  if (!apiKey) throw new PermanentError("Cadastre a chave da IA em Configurações → Inteligência dos agentes.");
  try {
    const res = await new Anthropic({ apiKey, timeout: 90_000, maxRetries: 1 }).beta.messages.create({
      model: AI_MODEL,
      max_tokens: maxTokens,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      system,
      messages: [{ role: "user", content: user }],
    });
    if (res.stop_reason !== "end_turn") throw new RetryableError(`A IA não terminou a resposta (${res.stop_reason}).`);
    return parse(JSON.parse(res.content.map((b) => (b.type === "text" ? b.text : "")).join("")));
  } catch (err) {
    if (err instanceof RetryableError || err instanceof PermanentError) throw err;
    const problem = explain(err);
    if (err instanceof Anthropic.AuthenticationError) {
      await markAiInvalid(organizationId, problem);
      throw new PermanentError(problem);
    }
    if (err instanceof Anthropic.PermissionDeniedError || (err instanceof Anthropic.BadRequestError && /credit|billing/i.test(err.message))) throw new PermanentError(problem);
    throw new RetryableError(problem);
  }
}

/** Classificação por palavras-chave, usada sem chave de IA (e como rede de segurança). */
export function classifyByKeywords(text: string): Intent {
  const t = text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/\b(atendente|humano|pessoa|alguem|ligar|me liga|falar com (voce|alguem|o responsavel))\b/.test(t)) return "WANTS_HUMAN";
  if (/\b(nao (tenho )?interesse|nao quero|sair|parar|pare|remover|descadastr)/.test(t)) return "NOT_INTERESTED";
  if (/\b(quero (comprar|fechar|contratar)|vamos fechar|fechado|pode (mandar|enviar) o (contrato|pix|boleto)|como (faco para )?pag)/.test(t)) return "READY_TO_BUY";
  if (/\b(caro|preco|valor|quanto custa|desconto|muito alto|orcamento)\b/.test(t)) return "PRICE_OBJECTION";
  if (/\b(golpe|confi|garantia|referencia|e seguro|cnpj|avaliac)/.test(t)) return "TRUST_OBJECTION";
  if (/\b(vou pensar|depois|mais tarde|outro dia|semana que vem|agora nao)\b/.test(t)) return "THINKING";
  if (/\?|\b(como|qual|quais|quando|onde|funciona)\b/.test(t)) return "QUESTION";
  if (/\b(sim|quero|interesse|gostei|legal|bacana|pode|manda|claro|top|show|ok)\b/.test(t)) return "INTERESTED";
  return "OTHER";
}

export const claudeEngine: AiEngine = {
  async respond(input) {
    const lead = JSON.stringify(input.lead, null, 1);
    const user = `Dados do cliente no CRM:\n${lead}\n\nConversa até agora:\n${formatHistory(input.history)}\n\n${
      input.opening ? "Escreva a primeira mensagem desta etapa, de acordo com o objetivo." : "Responda à última mensagem do cliente."
    }`;
    const parsed = await callClaude(input.organizationId, systemPrompt(input), user, responseJsonSchema, (v) => responseSchema.parse(v), 4000);
    const allowed = new Set(input.materials.map((m) => m.id));
    return { ...parsed, intent: parsed.intent as Intent, reply: parsed.reply.trim().slice(0, 1500), materialIds: parsed.materialIds.filter((id) => allowed.has(id)).slice(0, 2) };
  },
  async classify({ organizationId, text, history, instructions }) {
    const key = await aiKeyFor(organizationId);
    if (!key) return { intent: classifyByKeywords(text), reason: "Classificado por palavras-chave (sem chave de IA).", usedAi: false };
    const system = `Classifique a intenção da última mensagem de um cliente brasileiro numa conversa comercial de WhatsApp. Intenções: ${INTENTS.map((x) => `${x.value} = ${x.label}`).join("; ")}; OTHER = nenhuma destas.${instructions ? `\nOrientação: ${instructions}` : ""}`;
    const r = await callClaude(organizationId, system, `Conversa:\n${formatHistory(history)}\n\nÚltima mensagem do cliente: ${text}`, classifyJsonSchema, (v) => classifySchema.parse(v), 1000);
    return { intent: r.intent as Intent, reason: r.reason, usedAi: true };
  },
};

let engine: AiEngine = claudeEngine;
/** Testes trocam a IA real por uma falsa. */
export const setAiEngine = (e: AiEngine) => {
  engine = e;
};
export const ai = () => engine;

/** Últimas mensagens da conversa do lead, em ordem cronológica. */
export async function conversationHistory(organizationId: string, leadId: string, limit = 30): Promise<ConversationTurn[]> {
  const msgs = await prisma.whatsAppMessage.findMany({
    where: { organizationId, conversation: { leadId }, status: { notIn: ["FAILED", "DRAFT"] } },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { direction: true, body: true, createdAt: true, sentAt: true },
  });
  return msgs.reverse().map((m) => ({ direction: m.direction, body: m.body, at: m.sentAt ?? m.createdAt }));
}
