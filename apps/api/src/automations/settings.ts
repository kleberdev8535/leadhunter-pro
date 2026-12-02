import { z } from "zod";

/** Configurações de cada automação (painel "Configurações" do editor). */
export const settingsSchema = z.object({
  /** Desligado por padrão: as mensagens saem na hora. Ligado: só no horário comercial (Configurações → WhatsApp). */
  respectBusinessHours: z.boolean().default(false),
  /** Se uma pessoa escrever para o contato (pela plataforma ou pelo celular), a automação para. */
  stopOnHumanReply: z.boolean().default(true),
  /** Permite que o mesmo lead passe de novo por esta automação depois de concluir. */
  allowReentry: z.boolean().default(false),
  /** Se o lead já estiver em outra automação: "skip" = não inicia; "replace" = encerra a outra e inicia esta. */
  whenLeadBusy: z.enum(["skip", "replace"]).default("skip"),
  /** Teto de mensagens enviadas por execução (proteção contra loops e excesso). */
  maxMessagesPerRun: z.number().int().min(1).max(100).default(25),
});

export type AutomationSettings = z.infer<typeof settingsSchema>;

export const parseSettings = (raw: unknown): AutomationSettings => settingsSchema.parse(raw && typeof raw === "object" ? raw : {});
