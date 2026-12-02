import { createServer } from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { attachSocketGateway } from "./office/gateway/socket-gateway.js";
import { TaskRunner } from "./tasks/services/task-runner.js";
import { PostgresTaskQueue } from "./tasks/queues/task-queue.js";
import { HANDLERS } from "./agents/workers/index.js";
import { purgeExpiredSearchResults } from "./modules/crm/crm.service.js";
import { activeProvider, restoreConnections, stopAll as stopWhatsApp } from "./whatsapp/whatsapp.service.js";
import { dispatchDue } from "./whatsapp/messages.service.js";
import { runOutreach } from "./whatsapp/outreach.service.js";
import { generateTaskNotifications } from "./modules/workspace/workspace.service.js";
import { recoverStaleJobs, tick as automationTick } from "./automations/engine.js";
import { scanNoReply } from "./automations/triggers.js";
import { domainEvents } from "./lib/domain-events.js";

const server = createServer(createApp());
const gateway = attachSocketGateway(server);

// Com RUN_WORKERS=false a API só atende HTTP e os agentes rodam em outro processo (src/worker.ts).
// Com RUN_BACKGROUND=false a API não faz nenhum trabalho em segundo plano (WhatsApp, filas, automações,
// lembretes): serve para rodar localmente apontando para o banco de produção sem disputar com o Render.
const background = process.env.RUN_BACKGROUND !== "false";
const runner = process.env.RUN_WORKERS === "false" || !background ? null : new TaskRunner({ handlers: HANDLERS, queue: new PostgresTaskQueue() });

server.listen(env.PORT, () => {
  logger.info(`API LeadHunter Pro em http://localhost:${env.PORT}`);
  runner?.start();
  if (!background) {
    logger.warn("RUN_BACKGROUND=false: WhatsApp, filas, automações e lembretes desligados nesta instância");
    return;
  }
  // Política da Places API: resultados não importados ficam no máximo 30 dias.
  const purge = () => purgeExpiredSearchResults().then((n) => n && logger.info({ n }, "resultados de busca expirados removidos")).catch((err) => logger.error({ err }, "falha na limpeza"));
  void purge();
  setInterval(purge, 24 * 3_600_000).unref();
  // WhatsApp: retoma sessões salvas e despacha a fila respeitando intervalo/limite.
  void restoreConnections().catch((err) => logger.error({ err }, "falha ao restaurar WhatsApp"));
  let dispatching = false;
  setInterval(() => {
    if (dispatching) return;
    dispatching = true;
    void runOutreach().then(() => dispatchDue(activeProvider)).catch((err) => logger.error({ err }, "falha no despacho")).finally(() => (dispatching = false));
  }, 3000).unref();
  // Motor de automações: jobs vencidos (próximo módulo, fim de espera, respostas) a cada segundo.
  // Os horários ficam no banco, então nada se perde se o servidor reiniciar.
  void recoverStaleJobs().catch((err) => logger.error({ err }, "falha ao recuperar jobs de automação"));
  let automating = false;
  setInterval(() => {
    if (automating) return;
    automating = true;
    void automationTick().catch((err) => logger.error({ err }, "falha no motor de automações")).finally(() => (automating = false));
  }, 1000).unref();
  setInterval(() => void recoverStaleJobs().catch(() => undefined), 5 * 60_000).unref();
  // Gatilho "Lead sem responder": varredura a cada 5 minutos.
  setInterval(() => void scanNoReply().catch((err) => logger.error({ err }, "falha na varredura de leads sem resposta")), 5 * 60_000).unref();
  // Lembretes de tarefas (follow-ups) a cada minuto.
  setInterval(() => void generateTaskNotifications().catch((err) => logger.error({ err }, "falha nos lembretes")), 60_000).unref();
});

async function shutdown(signal: string) {
  logger.info({ signal }, "encerrando");
  // Para de pegar tarefas e espera as que estão rodando terminarem o passo atual.
  await runner?.stop();
  await domainEvents.drain();
  await stopWhatsApp();
  await gateway.close();
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("unhandledRejection", (err) => logger.error({ err }, "unhandledRejection"));
