import { prisma } from "../lib/prisma.js";
import { badRequest, notFound } from "../lib/errors.js";
import type { AgentRole } from "./catalog.js";

export const AGENT_ROLES: { role: AgentRole; label: string; name: string; instructions: string }[] = [
  {
    role: "ATTENDANCE",
    label: "Atendimento",
    name: "Ana — Atendimento",
    instructions: "Receba o cliente com cordialidade, entenda o que ele precisa e responda dúvidas usando apenas a base de conhecimento. Faça uma pergunta por vez.",
  },
  {
    role: "SALES",
    label: "Vendas",
    name: "Bruno — Vendas",
    instructions: "Conduza a conversa para o próximo passo da compra. Destaque benefícios ligados à necessidade que o cliente contou. Não pressione e não invente condições.",
  },
  {
    role: "FOLLOW_UP",
    label: "Follow-up",
    name: "Clara — Follow-up",
    instructions: "Retome conversas paradas com mensagens curtas e leves, lembrando o assunto anterior. Se o cliente disser que não tem interesse, agradeça e encerre.",
  },
  {
    role: "OBJECTIONS",
    label: "Objeções",
    name: "Diego — Objeções",
    instructions: "Acolha a objeção, confirme que entendeu e responda com os argumentos da base de conhecimento. Se a objeção pedir uma condição que não está na base, transfira para um humano.",
  },
  {
    role: "QUALIFICATION",
    label: "Qualificação",
    name: "Eva — Qualificação",
    instructions: "Descubra, com perguntas curtas e naturais, se o cliente tem necessidade, orçamento e momento para comprar. Considere qualificado quem tem necessidade clara e quer avançar.",
  },
  {
    role: "INTENT",
    label: "Classificação de intenção",
    name: "Íris — Classificação",
    instructions: "Classifique a intenção da última mensagem do cliente considerando o histórico.",
  },
];

/** Cria os perfis padrão na primeira vez (idempotente). */
export async function ensureDefaultAgents(organizationId: string) {
  const existing = await prisma.conversationAgent.count({ where: { organizationId } });
  if (existing > 0) return;
  await prisma.conversationAgent.createMany({
    data: AGENT_ROLES.map((r) => ({ organizationId, role: r.role, name: r.name, instructions: r.instructions })),
  });
}

export async function listAgents(organizationId: string) {
  await ensureDefaultAgents(organizationId);
  return prisma.conversationAgent.findMany({ where: { organizationId }, orderBy: [{ role: "asc" }, { createdAt: "asc" }] });
}

export interface AgentInput {
  role: AgentRole;
  name: string;
  instructions: string;
  knowledgeBase: string;
  tone: string;
  isActive: boolean;
}

export async function createAgent(organizationId: string, input: AgentInput) {
  if (!AGENT_ROLES.some((r) => r.role === input.role)) throw badRequest("Papel inválido");
  return prisma.conversationAgent.create({ data: { organizationId, ...input } });
}

export async function updateAgent(organizationId: string, id: string, input: Partial<AgentInput>) {
  const agent = await prisma.conversationAgent.findFirst({ where: { id, organizationId } });
  if (!agent) throw notFound("Agente não encontrado");
  return prisma.conversationAgent.update({ where: { id }, data: input });
}

/** Agentes usados por automações não são apagados: são desativados, e a validação avisa. */
export async function deleteAgent(organizationId: string, id: string) {
  const agent = await prisma.conversationAgent.findFirst({ where: { id, organizationId } });
  if (!agent) throw notFound("Agente não encontrado");
  const automations = await prisma.automation.findMany({ where: { organizationId, deletedAt: null }, select: { draftGraph: true } });
  const used = automations.some((a) => JSON.stringify(a.draftGraph).includes(id));
  if (used) {
    await prisma.conversationAgent.update({ where: { id }, data: { isActive: false } });
    return { deactivated: true };
  }
  await prisma.conversationAgent.delete({ where: { id } });
  return { deactivated: false };
}
