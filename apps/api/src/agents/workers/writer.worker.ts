import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { PermanentError } from "../../tasks/task.errors.js";
import type { TaskContext } from "../../tasks/task-context.js";
import { scheduleInitial } from "../../whatsapp/outreach.service.js";
import { generateMessagesParams, type GenerateMessagesParams } from "../../tasks/task.schemas.js";

export type MessageKind = GenerateMessagesParams["kind"];

export interface TemplateVars {
  empresa: string;
  cidade: string | null;
  remetente: string;
  servico: string;
  temSite: boolean;
  nicho?: string | null;
  contato?: string | null;
  /** O lead veio do Google Maps? Só então a mensagem pode dizer "vi no Google". Padrão: true. */
  doGoogle?: boolean;
}

const PRODUCT = "uma plaquinha com NFC para as mesas: o cliente aproxima o celular, abre o cardápio online e já faz o pedido por ali";

/** Argumento por tipo de casa. É uma possibilidade genérica, nunca uma afirmação sobre a empresa. */
const NICHE_ANGLES: { match: RegExp; angle: string }[] = [
  { match: /pizza|hamburg|lanch|pastel/i, angle: "ajuda a agilizar os pedidos nos horários de pico" },
  { match: /\bbar(es)?\b|petisc/i, angle: "deixa mais fácil pedir a próxima rodada sem esperar o garçom" },
  { match: /caf[eé]|padaria|doceria|confeit|sorvet|a[cç]a[ií]/i, angle: "ajuda a diminuir a fila do balcão e a mostrar as novidades do dia" },
  { match: /marmit|delivery/i, angle: "facilita para quem retira no local já ver o cardápio do dia e pedir" },
];

export function nicheAngle(nicho: string | null | undefined): string {
  return (nicho && NICHE_ANGLES.find((n) => n.match.test(nicho))?.angle) || "ajuda a agilizar o atendimento e dispensa reimprimir cardápio a cada mudança";
}

const greet = (v: TemplateVars) => (v.contato ? `Olá, ${v.contato.split(" ")[0]}, tudo bem?` : "Olá, tudo bem?");
const OPT_OUT_LINE = "Se preferir não receber mensagens, é só responder SAIR.";
const found = (v: TemplateVars) => (v.doGoogle === false ? `Estou entrando em contato com ${v.empresa}` : `Encontrei ${v.empresa} no Google`) + (v.cidade ? `, em ${v.cidade}` : "");

/**
 * Templates fixos, gerados no backend (sem IA). Regra: só afirmar o que o sistema sabe de verdade.
 * Nunca dizer que "analisou" a casa nem inventar números.
 */
const TEMPLATES: Record<MessageKind, (v: TemplateVars) => string> = {
  INITIAL: (v) =>
    `${greet(v)} Sou ${v.remetente} e trabalho com ${v.servico}. ${found(v)}, e queria apresentar ${PRODUCT}. ${v.temSite ? "Ela funciona junto com o site que vocês já têm e" : "Não precisa ter site, e"} ${nicheAngle(v.nicho)}. Posso te mandar um exemplo de como fica?\n\n${OPT_OUT_LINE}`,
  NO_WEBSITE: (v) =>
    // Só fala de "perfil do Google sem site" quando o lead veio de lá e o Google não informou site.
    v.temSite || v.doGoogle === false
      ? TEMPLATES.INITIAL(v)
      : `${greet(v)} Sou ${v.remetente} e trabalho com ${v.servico}. ${found(v)} e não encontrei um site informado no perfil. Trabalho com ${PRODUCT}. Não precisa ter site, e ${nicheAngle(v.nicho)}. Posso te mandar um exemplo de como fica?\n\n${OPT_OUT_LINE}`,
  FOLLOW_UP: (v) =>
    `Olá! Aqui é ${v.remetente} de novo. Conseguiu ver minha mensagem sobre a plaquinha NFC com cardápio e pedido online para ${v.empresa}? Posso te mandar um exemplo. Se não for o momento, sem problemas: é só responder SAIR que não escrevo mais.`,
  MEETING: (v) =>
    `Olá! Para eu entender melhor a ${v.empresa} e mostrar uma proposta sob medida, que tal uma conversa rápida de 15 minutos? Me diga o melhor dia e horário para você.`,
  PROPOSAL: (v) =>
    `Olá! Conforme conversamos, preparei a proposta de ${v.servico} para a ${v.empresa}. Posso enviar por aqui e tirar suas dúvidas?`,
  CLOSING: (v) =>
    `Olá! Como não tivemos retorno, vou encerrar meu contato por aqui para não incomodar. Se no futuro a ${v.empresa} precisar de ${v.servico}, fico à disposição. Obrigado!`,
};

/** Texto próprio do usuário (Configurações → Prospecção) para a primeira mensagem. */
export function renderCustom(template: string, v: TemplateVars): string {
  const values: Record<string, string> = { empresa: v.empresa, cidade: v.cidade ?? "", remetente: v.remetente, servico: v.servico, contato: v.contato ?? "" };
  const text = template.replace(/\{(\w+)\}/g, (all, k: string) => values[k] ?? all).trim();
  // A saída precisa estar sempre presente na primeira abordagem.
  return /\bsair\b/i.test(text) ? text : `${text}\n\n${OPT_OUT_LINE}`;
}

export function renderTemplate(kind: MessageKind, vars: TemplateVars, custom?: string | null): string {
  if (custom && (kind === "INITIAL" || kind === "NO_WEBSITE")) return renderCustom(custom, vars);
  return TEMPLATES[kind](vars);
}

/** Perfil comercial da organização (Configurações → Prospecção): quem assina e o que oferece. */
export async function commercialProfile(organizationId: string) {
  const cfg = await prisma.aIConfiguration.findUnique({ where: { organizationId }, select: { senderName: true, serviceOffered: true } });
  const s = await prisma.organizationSettings.findUnique({ where: { organizationId }, select: { outreachTemplate: true } });
  return { senderName: cfg?.senderName ?? null, serviceOffered: cfg?.serviceOffered ?? null, template: s?.outreachTemplate ?? null };
}

/** Uma mensagem para um lead específico (botão "Gerar mensagem" da Central de Mensagens). */
export async function composeForLead(organizationId: string, leadId: string, kind: MessageKind, overrides: { senderName?: string; serviceOffered?: string } = {}) {
  const [lead, profile] = await Promise.all([
    prisma.lead.findFirst({ where: { id: leadId, organizationId, deletedAt: null } }),
    commercialProfile(organizationId),
  ]);
  if (!lead) throw new PermanentError("Lead não encontrado");
  const remetente = overrides.senderName || profile.senderName;
  const servico = overrides.serviceOffered || profile.serviceOffered;
  if (!remetente || !servico) throw new PermanentError("Defina seu nome e o serviço oferecido em Configurações → Prospecção.");
  return renderTemplate(kind, {
    empresa: lead.companyName,
    cidade: lead.city,
    remetente,
    servico,
    temSite: !!lead.website,
    nicho: lead.niche ?? lead.category,
    contato: lead.contactName,
    doGoogle: !!lead.placeId,
  }, profile.template);
}

/** WriterWorker → GENERATE_MESSAGES: rascunhos personalizados. Não envia nada. */
export async function writeMessages(ctx: TaskContext): Promise<Prisma.InputJsonValue> {
  const p = generateMessagesParams.parse(ctx.task.parameters);
  const org = ctx.organizationId;
  const profile = await commercialProfile(org);
  const remetente = p.senderName || profile.senderName;
  const servico = p.serviceOffered || profile.serviceOffered;
  if (!remetente || (!servico && !p.templates)) throw new PermanentError("Defina seu nome e o serviço oferecido em Configurações → Prospecção para o Writer assinar as mensagens.");

  let searchJobId: string | undefined;
  if (p.searchTaskId) {
    const search = await prisma.agentTask.findFirst({ where: { id: p.searchTaskId, organizationId: org } });
    searchJobId = (search?.result as { searchJobId?: string } | null)?.searchJobId;
  }
  const leads = await prisma.lead.findMany({
    where: {
      organizationId: org,
      deletedAt: null,
      score: { gte: p.minScore },
      ...(p.freshOnly
        ? {
            phoneE164: { not: null },
            lastContactAt: null,
            OR: [{ hasWhatsapp: null }, { hasWhatsapp: true }],
            stage: { key: { in: ["new", "qualified"] } },
            outreach: { none: { kind: "INITIAL", status: { not: "CANCELLED" as const } } },
          }
        : {}),
      ...(p.stageKey ? { stage: { key: p.stageKey } } : {}),
      ...(searchJobId ? { searchResults: { some: { searchJobId } } } : {}),
    },
    orderBy: [{ score: "desc" }, { createdAt: "asc" }],
    take: p.limit,
  });

  // Respeita a lista de bloqueio / opt-out.
  const phones = leads.map((l) => l.phoneE164).filter((x): x is string => !!x);
  const blocked = new Set(
    (await prisma.suppressionList.findMany({ where: { organizationId: org, phoneE164: { in: phones } }, select: { phoneE164: true } })).map((s) => s.phoneE164),
  );

  const drafts: { leadId: string; companyName: string; body: string }[] = [];
  let suppressed = 0;
  let scheduled = 0;
  for (const [i, lead] of leads.entries()) {
    if (lead.phoneE164 && blocked.has(lead.phoneE164)) {
      suppressed++;
      continue;
    }
    const vars = {
      empresa: lead.companyName,
      cidade: lead.city,
      remetente,
      servico: servico ?? "",
      temSite: !!lead.website,
      nicho: lead.niche ?? lead.category,
      contato: lead.contactName,
      doGoogle: !!lead.placeId,
    };
    // Pedido com texto próprio: as versões se alternam entre as empresas.
    const body = p.templates ? renderCustom(p.templates[drafts.length % p.templates.length]!, vars) : renderTemplate(p.kind, vars, profile.template);
    const followUpBody = p.templates ? (p.followUp ? renderCustom(p.followUp, vars) : "") : null;
    await prisma.leadActivity.create({
      data: {
        organizationId: org,
        leadId: lead.id,
        type: "MESSAGE_PREPARED",
        description: p.autoSend ? "Mensagem preparada pelo Writer (envio automático)" : "Mensagem preparada pelo Writer (aguarda revisão)",
        metadata: { kind: p.kind, body, taskId: ctx.task.id },
      },
    });
    if (p.autoSend && (await scheduleInitial(org, { leadId: lead.id, body, followUpBody, createdById: ctx.task.createdById, teamRunId: p.teamRunId }))) scheduled++;
    drafts.push({ leadId: lead.id, companyName: lead.companyName, body });
    await ctx.progress(((i + 1) / leads.length) * 100);
  }
  await ctx.log(`${drafts.length} rascunhos criados${suppressed ? `, ${suppressed} leads na lista de bloqueio ignorados` : ""}. ${p.autoSend ? `${scheduled} programadas para envio automático.` : "Nenhuma mensagem foi enviada."}`);
  return { drafts, suppressed, scheduled, sent: 0 };
}
