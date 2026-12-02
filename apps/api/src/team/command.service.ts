import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { NICHES, NICHE_KEYS, type NicheKey } from "../agents/niches.js";
import { credentialHint, decryptSecret, encryptSecret } from "../lib/crypto.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";

/**
 * Comando em texto livre → plano estruturado. A IA só interpreta e redige: quem executa são as mesmas
 * tarefas validadas de sempre, depois que a pessoa confere e confirma o plano.
 */
const PROVIDER = "AI_ANTHROPIC" as const;
export const AI_MODEL = "claude-opus-5-5";
const UFS = ["AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO"] as const;
const PLACEHOLDERS = ["empresa", "cidade", "remetente"];

const planSchema = z.object({
  action: z.enum(["MISSION", "CRM_MESSAGES", "REPORT", "UNSUPPORTED"]),
  summary: z.string(),
  niches: z.array(z.enum(NICHE_KEYS)),
  customNiche: z.string().nullable(),
  city: z.string().nullable(),
  state: z.enum(UFS).nullable(),
  neighborhood: z.string().nullable(),
  quantity: z.number().int(),
  website: z.enum(["any", "with", "without"]),
  minRating: z.number().nullable(),
  minReviews: z.number().int().nullable(),
  sendMessages: z.boolean(),
  templates: z.array(z.string()),
  followUp: z.string().nullable(),
  warnings: z.array(z.string()),
});
export type CommandPlan = z.infer<typeof planSchema> & { missing: string[]; usedAi: boolean };

const nullable = (type: string) => ({ anyOf: [{ type }, { type: "null" }] });
const jsonSchema = {
  type: "object",
  additionalProperties: false,
  required: Object.keys(planSchema.shape),
  properties: {
    action: { type: "string", enum: ["MISSION", "CRM_MESSAGES", "REPORT", "UNSUPPORTED"] },
    summary: { type: "string" },
    niches: { type: "array", items: { type: "string", enum: NICHE_KEYS } },
    customNiche: nullable("string"),
    city: nullable("string"),
    state: { anyOf: [{ type: "string", enum: UFS }, { type: "null" }] },
    neighborhood: nullable("string"),
    quantity: { type: "integer" },
    website: { type: "string", enum: ["any", "with", "without"] },
    minRating: nullable("number"),
    minReviews: nullable("integer"),
    sendMessages: { type: "boolean" },
    templates: { type: "array", items: { type: "string" } },
    followUp: nullable("string"),
    warnings: { type: "array", items: { type: "string" } },
  },
};

const SYSTEM = `Você transforma o pedido de um vendedor brasileiro em um plano para uma equipe de prospecção. Responda em português do Brasil.

Ações:
- MISSION: buscar empresas novas no Google Maps, cadastrar e, se pedido, escrever para elas no WhatsApp.
- CRM_MESSAGES: escrever para leads já cadastrados que ainda não foram chamados.
- REPORT: gerar relatório dos resultados.
- UNSUPPORTED: qualquer outra coisa. Explique em summary o que não dá para fazer.

Busca: niches usa só as chaves abaixo, no máximo 5; se o ramo não existir na lista, deixe niches vazio e preencha customNiche. Se o pedido não citar o ramo, use restaurantes, pizzarias e hamburguerias. Se citar só "São Paulo", é a cidade de São Paulo, SP. Deduza a UF de cidades conhecidas. Sem cidade no pedido, city e state ficam null. quantity de 1 a 250; sem número, 20.
Ramos: ${NICHES.map((n) => `${n.key} (${n.label})`).join(", ")}.

Mensagens: sendMessages só é true se o pedido mandar enviar ou chamar as empresas. Se houver abordagem ou envio no pedido, escreva em templates 4 versões que digam a mesma coisa com palavras e estrutura diferentes, seguindo o tom e as instruções do pedido. Se o pedido trouxer um texto pronto para usar como está, devolva esse texto como única versão, sem reescrever. Se não houver abordagem descrita, baseie-se na mensagem padrão informada. Cada versão tem até 900 caracteres. Marcadores permitidos: {empresa}, {cidade} e {remetente} (nome de quem envia). Não invente preços, resultados, clientes, prazos nem análises da empresa que não estejam no pedido. Uma linha de saída ("responda SAIR") é acrescentada automaticamente: não a escreva. followUp é um lembrete curto e educado, com os mesmos marcadores, sobre o mesmo assunto.

warnings: partes do pedido que não serão atendidas (por exemplo áudio, imagem, ligação, Instagram, horário marcado, ou mudar limite diário e intervalo, que ficam em Configurações). summary: uma frase com o que será feito.`;

export async function aiStatus(organizationId: string) {
  const i = await prisma.integration.findUnique({ where: { organizationId_provider: { organizationId, provider: PROVIDER } } });
  return { configured: !!i?.encryptedCredentials, status: i?.status ?? "NOT_CONFIGURED", credentialHint: i?.credentialHint ?? null, lastError: i?.lastError ?? null };
}

const setStatus = (organizationId: string, status: "VALID" | "INVALID", lastError: string | null) =>
  prisma.integration.updateMany({ where: { organizationId, provider: PROVIDER }, data: { status, lastError, lastCheckedAt: new Date() } });

/** Chave de IA da organização (descriptografada) ou null. Compartilhada com os agentes das automações. */
export async function aiKeyFor(organizationId: string): Promise<string | null> {
  const i = await prisma.integration.findUnique({ where: { organizationId_provider: { organizationId, provider: PROVIDER } } });
  return i?.encryptedCredentials ? decryptSecret(i.encryptedCredentials) : null;
}

export const markAiInvalid = (organizationId: string, problem: string) => setStatus(organizationId, "INVALID", problem);

export const explain = (err: unknown) =>
  err instanceof Anthropic.AuthenticationError ? "A chave de IA foi recusada."
  : err instanceof Anthropic.PermissionDeniedError ? "A chave de IA não tem permissão para este modelo."
  : err instanceof Anthropic.RateLimitError ? "A IA atingiu o limite de uso. Tente de novo em instantes."
  : err instanceof Anthropic.BadRequestError && /credit|billing/i.test(err.message) ? "A conta de IA está sem créditos."
  : "A IA não respondeu agora.";

export async function saveAiKey(organizationId: string, apiKey: string) {
  const data = { status: "CONFIGURED" as const, encryptedCredentials: encryptSecret(apiKey), credentialHint: credentialHint(apiKey), lastError: null };
  await prisma.integration.upsert({
    where: { organizationId_provider: { organizationId, provider: PROVIDER } },
    create: { organizationId, provider: PROVIDER, ...data },
    update: data,
  });
  try {
    // Consulta gratuita: confere se a chave vale e se enxerga o modelo.
    await new Anthropic({ apiKey, timeout: 15_000 }).models.retrieve(AI_MODEL);
    await setStatus(organizationId, "VALID", null);
  } catch (err) {
    await setStatus(organizationId, "INVALID", explain(err));
  }
  return aiStatus(organizationId);
}

export async function removeAiKey(organizationId: string) {
  await prisma.integration.deleteMany({ where: { organizationId, provider: PROVIDER } });
}

async function askAi(apiKey: string, prompt: string, context: string) {
  const res = await new Anthropic({ apiKey, timeout: 60_000, maxRetries: 1 }).beta.messages.create({
    model: AI_MODEL,
    max_tokens: 16_000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: jsonSchema } },
    system: SYSTEM,
    messages: [{ role: "user", content: `${context}\n\nPedido do vendedor:\n${prompt}` }],
  });
  if (res.stop_reason !== "end_turn") throw new Error(`resposta incompleta: ${res.stop_reason}`);
  return planSchema.parse(JSON.parse(res.content.map((b) => (b.type === "text" ? b.text : "")).join("")));
}

const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const CITIES: [string, string, (typeof UFS)[number]][] = [
  ["São Paulo", "sao paulo", "SP"], ["Rio de Janeiro", "rio de janeiro", "RJ"], ["Belo Horizonte", "belo horizonte", "MG"], ["Curitiba", "curitiba", "PR"],
  ["Porto Alegre", "porto alegre", "RS"], ["Salvador", "salvador", "BA"], ["Fortaleza", "fortaleza", "CE"], ["Recife", "recife", "PE"], ["Brasília", "brasilia", "DF"],
  ["Goiânia", "goiania", "GO"], ["Manaus", "manaus", "AM"], ["Belém", "belem", "PA"], ["Florianópolis", "florianopolis", "SC"], ["Vitória", "vitoria", "ES"],
  ["Campinas", "campinas", "SP"], ["Guarulhos", "guarulhos", "SP"], ["Osasco", "osasco", "SP"], ["Barueri", "barueri", "SP"], ["Santo André", "santo andre", "SP"],
  ["São Bernardo do Campo", "sao bernardo do campo", "SP"], ["Santos", "santos", "SP"], ["Sorocaba", "sorocaba", "SP"], ["Ribeirão Preto", "ribeirao preto", "SP"],
  ["Carapicuíba", "carapicuiba", "SP"], ["Cotia", "cotia", "SP"], ["Jundiaí", "jundiai", "SP"], ["Niterói", "niteroi", "RJ"],
];

/** Leitor básico, sem IA: entende quantidade, cidade, ramo, site, nota e um texto pronto entre aspas. */
export function parseBasic(prompt: string): z.infer<typeof planSchema> {
  const quoted = prompt.match(/["“]([^"”]{20,})["”]/)?.[1] ?? prompt.match(/(?:mensagem|texto)\s*:\s*([\s\S]{20,})$/i)?.[1];
  // O texto da mensagem não pode confundir a leitura dos filtros.
  const p = plain(quoted ? prompt.replace(quoted, " ") : prompt);
  const explicit = prompt.match(/\b(?:em|de|do|da)\s+(\p{Lu}[\p{L}'\s]{2,40}?)\s*[/,-]\s*([A-Z]{2})\b/u);
  const uf = UFS.find((u) => u === explicit?.[2]);
  const known = CITIES.find(([, key]) => new RegExp(`\\b${key}\\b`).test(p));
  const niches = NICHES.filter((n) => new RegExp(`\\b${plain(n.query).replace(/s$/, "")}s?\\b`).test(p) || p.includes(plain(n.label))).map((n) => n.key as NicheKey);
  const specific = niches.filter((k) => !niches.includes("japoneses") || k !== "restaurantes").slice(0, 5);
  const mentions = /\b(mensagem|mensagens|whatsapp|zap|chame|chamar|aborda\w*)\b/.test(p);
  const search = /\b(prospect\w*|busc\w*|ach\w*|encontr\w*|procur\w*|consig\w*|traga|traz\w*)\b/.test(p);
  const action = /\brelatorio\b/.test(p) && !search ? "REPORT" : !search && mentions && /\b(leads?|crm|cadastrad\w*)\b/.test(p) ? "CRM_MESSAGES" : "MISSION";
  const rating = p.match(/(?:nota|avaliacao)\D{0,20}(\d(?:[.,]\d)?)/)?.[1];
  return {
    action,
    summary: action === "REPORT" ? "Gerar o relatório dos últimos 30 dias." : action === "CRM_MESSAGES" ? "Escrever para os leads novos do CRM." : "Buscar empresas novas e cadastrar no CRM.",
    niches: specific.length ? specific : ["restaurantes", "pizzarias", "hamburguerias"],
    customNiche: null,
    city: uf ? explicit![1]!.trim() : (known?.[0] ?? null),
    state: uf ?? known?.[2] ?? null,
    neighborhood: null,
    quantity: Number(p.match(/\b(\d{1,3})\b(?!\s*(?:estrelas|[.,]\d))/)?.[1] ?? 20),
    website: /sem site/.test(p) && !/com (ou|e) sem site|com site/.test(p) ? "without" : /com site/.test(p) && !/sem site/.test(p) ? "with" : "any",
    minRating: rating ? Number(rating.replace(",", ".")) : null,
    minReviews: null,
    sendMessages: mentions && /\b(envi\w*|mand\w*|dispar\w*|cham\w*|abord\w*)\b/.test(p) && !/\bnao (envi|mand|dispar|cham)\w*/.test(p),
    templates: quoted ? [quoted.trim()] : [],
    followUp: null,
    warnings: mentions && !quoted ? ["Sem a chave de IA, a abordagem descrita não vira mensagem. Escreva o texto pronto entre aspas no pedido ou edite abaixo."] : [],
  };
}

const clean = (t: string) => t.trim().slice(0, 1200);
const badPlaceholder = (t: string) => [...t.matchAll(/\{(\w+)\}/g)].some((m) => !PLACEHOLDERS.includes(m[1]!));

export async function planCommand(organizationId: string, prompt: string): Promise<CommandPlan> {
  const [integration, settings, profile] = await Promise.all([
    prisma.integration.findUnique({ where: { organizationId_provider: { organizationId, provider: PROVIDER } } }),
    prisma.organizationSettings.findUnique({ where: { organizationId } }),
    prisma.aIConfiguration.findUnique({ where: { organizationId }, select: { serviceOffered: true } }),
  ]);
  let raw: z.infer<typeof planSchema> | null = null;
  let aiProblem: string | null = null;
  if (integration?.encryptedCredentials) {
    try {
      raw = await askAi(
        decryptSecret(integration.encryptedCredentials),
        prompt,
        `Serviço oferecido: ${profile?.serviceOffered ?? "não informado"}\nMensagem padrão:\n${settings?.outreachTemplate ?? "não definida"}`,
      );
    } catch (err) {
      logger.warn({ organizationId, status: err instanceof Anthropic.APIError ? err.status : undefined, type: (err as Error).name }, "IA não interpretou o comando");
      aiProblem = explain(err);
      if (err instanceof Anthropic.AuthenticationError) await setStatus(organizationId, "INVALID", aiProblem);
    }
  }
  const usedAi = !!raw;
  const plan = raw ?? parseBasic(prompt);
  const templates = plan.templates.map(clean).filter((t) => t.length >= 10 && !badPlaceholder(t)).slice(0, 5);
  const missing: string[] = [];
  if (plan.action === "MISSION") {
    if (!plan.city || !plan.state) missing.push("a cidade e o estado (ex.: Osasco/SP)");
  }
  if (plan.sendMessages && templates.length === 0 && !settings?.outreachTemplate) missing.push("o texto da mensagem");
  const limits = settings ? [`Saem no máximo ${settings.dailyMessageLimit} mensagens por dia, uma a cada ${settings.messageIntervalSec}s, das ${settings.sendHourStart}h às ${settings.sendHourEnd}h.`] : [];
  return {
    ...plan,
    niches: plan.niches.slice(0, 5),
    customNiche: plan.customNiche?.trim().slice(0, 60) || null,
    neighborhood: plan.neighborhood?.trim().slice(0, 120) || null,
    quantity: Math.min(250, Math.max(1, plan.quantity)),
    minRating: plan.minRating === null ? null : Math.min(5, Math.max(0, plan.minRating)),
    minReviews: plan.minReviews === null ? null : Math.max(0, plan.minReviews),
    templates: templates.length ? templates : settings?.outreachTemplate && plan.sendMessages ? [settings.outreachTemplate] : [],
    followUp: plan.followUp && !badPlaceholder(plan.followUp) ? clean(plan.followUp) : null,
    warnings: [...(aiProblem ? [`${aiProblem} Usei a leitura básica: confira o plano com atenção.`] : []), ...plan.warnings, ...(plan.sendMessages ? limits : [])].slice(0, 8),
    missing,
    usedAi,
  };
}
