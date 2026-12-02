import { prisma } from "../lib/prisma.js";

export interface LeadForVars {
  companyName: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  niche: string | null;
  customFields: unknown;
  owner?: { name: string } | null;
  stage?: { name: string } | null;
}

export interface VarContext {
  lead: LeadForVars;
  senderName?: string | null;
  serviceOffered?: string | null;
  lastReply?: string | null;
}

/** Carrega o necessário para preencher as variáveis de um lead. */
export async function loadVarContext(organizationId: string, leadId: string, lastReply?: string | null): Promise<VarContext | null> {
  const [lead, ai] = await Promise.all([
    prisma.lead.findFirst({
      where: { id: leadId, organizationId, deletedAt: null },
      select: { companyName: true, contactName: true, phone: true, email: true, city: true, niche: true, customFields: true, owner: { select: { name: true } }, stage: { select: { name: true } } },
    }),
    prisma.aIConfiguration.findUnique({ where: { organizationId }, select: { senderName: true, serviceOffered: true } }),
  ]);
  if (!lead) return null;
  return { lead, senderName: ai?.senderName, serviceOffered: ai?.serviceOffered, lastReply };
}

export function variableValues(ctx: VarContext): Record<string, string> {
  const l = ctx.lead;
  const custom = (l.customFields && typeof l.customFields === "object" ? l.customFields : {}) as Record<string, unknown>;
  const name = l.contactName?.trim() || l.companyName;
  const values: Record<string, string> = {
    nome: name,
    primeiro_nome: name.split(/\s+/)[0] ?? name,
    empresa: l.companyName,
    telefone: l.phone ?? "",
    email: l.email ?? "",
    cidade: l.city ?? "",
    ramo: l.niche ?? "",
    produto: String(custom.produto ?? custom.produto_interesse ?? ctx.serviceOffered ?? ""),
    responsavel: l.owner?.name ?? "",
    etapa: l.stage?.name ?? "",
    remetente: ctx.senderName ?? "",
    servico: ctx.serviceOffered ?? "",
    ultima_resposta: ctx.lastReply ?? "",
  };
  for (const [k, v] of Object.entries(custom)) if (v !== null && v !== undefined) values[`campo.${k}`] = String(v);
  return values;
}

/**
 * Troca {{variavel}} pelo valor do lead. Variáveis sem valor somem; espaços duplicados e vírgulas
 * soltas que sobram ("Olá, !") são limpos para a mensagem não sair quebrada.
 */
export function renderTemplate(text: string, ctx: VarContext, fallbacks: Record<string, string> = {}): string {
  const values = variableValues(ctx);
  return text
    .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => values[key] || fallbacks[key] || "")
    .replace(/[ \t]+([,.!?])/g, "$1")
    .replace(/,\s*([!?.])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
