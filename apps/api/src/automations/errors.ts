/** Falha temporária (WhatsApp desconectado, IA indisponível): o módulo é tentado de novo com espera crescente. */
export class RetryableError extends Error {
  constructor(message: string, public readonly retryAt?: Date) {
    super(message);
  }
}

/** Adiamento previsto (fora do horário, limite diário): reagenda sem contar como tentativa com erro. */
export class DeferError extends Error {
  constructor(message: string, public readonly until: Date) {
    super(message);
  }
}

/** Falha definitiva (configuração inválida, contato bloqueado): a execução para e mostra o motivo. */
export class PermanentError extends Error {
  constructor(message: string, public readonly outcome?: string) {
    super(message);
  }
}
