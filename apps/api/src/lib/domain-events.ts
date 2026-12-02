import { EventEmitter } from "node:events";
import { logger } from "./logger.js";

/**
 * Eventos de negócio publicados pelo CRM e pelo WhatsApp. O motor de automações assina estes eventos
 * para disparar gatilhos e retomar execuções, sem que o CRM precise conhecer as automações.
 */
export interface DomainEvents {
  "lead.created": { organizationId: string; leadId: string; source: "MANUAL" | "GOOGLE_MAPS" | "IMPORT" | "WHATSAPP" };
  "lead.stage_changed": { organizationId: string; leadId: string; fromStageId: string; toStageId: string; byAutomationRunId?: string | null };
  "lead.tag_added": { organizationId: string; leadId: string; tagId: string; byAutomationRunId?: string | null };
  "lead.owner_assigned": { organizationId: string; leadId: string; ownerId: string | null; byAutomationRunId?: string | null };
  "whatsapp.inbound": { organizationId: string; leadId: string; conversationId: string; messageId: string; body: string; isFirst: boolean; optOut: boolean; leadCreated: boolean };
  /** Mensagem escrita por uma pessoa (pela plataforma ou pelo celular), não pela automação. */
  "whatsapp.human_outbound": { organizationId: string; leadId: string; conversationId: string; messageId: string };
  "whatsapp.message_failed": { organizationId: string; messageId: string; automationRunId: string; error: string };
}

type Handler<K extends keyof DomainEvents> = (payload: DomainEvents[K]) => Promise<void> | void;

class DomainEventBus {
  private readonly emitter = new EventEmitter().setMaxListeners(50);
  /** Promessas em andamento (os testes aguardam o processamento terminar). */
  private readonly pending = new Set<Promise<void>>();

  on<K extends keyof DomainEvents>(name: K, handler: Handler<K>) {
    this.emitter.on(name, (payload: DomainEvents[K]) => {
      const p = Promise.resolve()
        .then(() => handler(payload))
        .catch((err) => logger.error({ err, event: name }, "falha ao processar evento de domínio"))
        .finally(() => this.pending.delete(p));
      this.pending.add(p);
    });
  }

  emit<K extends keyof DomainEvents>(name: K, payload: DomainEvents[K]) {
    this.emitter.emit(name, payload);
  }

  /** Espera os handlers disparados até agora (usado em testes e no desligamento). */
  async drain() {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }
}

export const domainEvents = new DomainEventBus();
