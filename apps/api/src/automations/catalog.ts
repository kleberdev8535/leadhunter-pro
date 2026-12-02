/**
 * Catálogo de módulos do construtor de automações. É a fonte única da verdade: o validador, o motor e a
 * tela (que gera os formulários a partir destes campos) usam a mesma definição.
 */

export type ModuleCategory = "trigger" | "message" | "ai" | "control" | "crm";

export type FieldType =
  | "text"
  | "routes"
  | "textarea"
  | "message"
  | "messageList"
  | "number"
  | "boolean"
  | "select"
  | "multiselect"
  | "media"
  | "mediaList"
  | "stage"
  | "tag"
  | "member"
  | "agent"
  | "automation"
  | "customField"
  | "keywords"
  | "time"
  | "weekdays"
  | "paths";

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  default?: unknown;
  min?: number;
  max?: number;
  /** Tipo de mídia aceito (media/mediaList). */
  mediaKind?: MediaKind;
  /** Papel do agente filtrado no seletor (agent). */
  agentRole?: AgentRole;
  /** Mostra o campo só quando outro campo tem um destes valores. */
  showIf?: { key: string; values: unknown[] };
}

export interface OutputDef {
  id: string;
  label: string;
}

export interface ModuleDef {
  type: string;
  category: ModuleCategory;
  label: string;
  description: string;
  fields: FieldDef[];
  /** Saídas fixas. Módulos com saídas dinâmicas calculam a partir da configuração (outputsFor). */
  outputs: OutputDef[];
  dynamicOutputs?: "paths" | "intents" | "routes";
  /** Executa só com a chave de IA configurada. */
  requiresAi?: boolean;
}

export type MediaKind = "IMAGE" | "AUDIO" | "VIDEO" | "DOCUMENT";
export type AgentRole = "ATTENDANCE" | "SALES" | "FOLLOW_UP" | "OBJECTIONS" | "QUALIFICATION" | "INTENT";

export const INTENTS = [
  { value: "INTERESTED", label: "Interessado" },
  { value: "QUESTION", label: "Com dúvidas" },
  { value: "PRICE_OBJECTION", label: "Objeção de preço" },
  { value: "TRUST_OBJECTION", label: "Objeção de confiança" },
  { value: "THINKING", label: "Quer pensar" },
  { value: "READY_TO_BUY", label: "Quer comprar" },
  { value: "NOT_INTERESTED", label: "Sem interesse" },
  { value: "WANTS_HUMAN", label: "Pediu atendimento humano" },
] as const;
export type Intent = (typeof INTENTS)[number]["value"] | "OTHER";
export const INTENT_VALUES = INTENTS.map((i) => i.value) as Intent[];

const SOURCE_OPTIONS = [
  { value: "MANUAL", label: "Cadastro manual" },
  { value: "GOOGLE_MAPS", label: "Google Maps" },
  { value: "IMPORT", label: "Importação" },
  { value: "WHATSAPP", label: "Contato pelo WhatsApp" },
];
const UNIT_OPTIONS = [
  { value: "seconds", label: "Segundos" },
  { value: "minutes", label: "Minutos" },
  { value: "hours", label: "Horas" },
  { value: "days", label: "Dias" },
];
const OUT: OutputDef[] = [{ id: "out", label: "Próximo" }];

const AI_CONVERSATION_OUTPUTS: OutputDef[] = [
  { id: "success", label: "Objetivo concluído" },
  { id: "failure", label: "Sem interesse" },
  { id: "handoff", label: "Transferir para humano" },
  { id: "no_reply", label: "Sem resposta" },
  { id: "limit", label: "Limite de mensagens" },
];

function aiConversation(type: string, label: string, role: AgentRole, description: string, objective: string): ModuleDef {
  return {
    type,
    category: "ai",
    label,
    description,
    requiresAi: true,
    outputs: AI_CONVERSATION_OUTPUTS,
    fields: [
      { key: "agentId", label: "Agente responsável", type: "agent", agentRole: role, required: true },
      { key: "objective", label: "Objetivo da interação", type: "textarea", default: objective, required: true },
      { key: "sendOpening", label: "O agente inicia a conversa", type: "boolean", default: false, help: "Ligado: o agente escreve a primeira mensagem. Desligado: ele espera o cliente falar." },
      { key: "instructions", label: "Instruções adicionais", type: "textarea", placeholder: "Ex.: ofereça a demonstração gratuita antes de falar em preço." },
      { key: "knowledge", label: "Base de conhecimento deste fluxo", type: "textarea", help: "Somada à base do agente. O agente só usa preços, condições e garantias escritos aqui ou na base do agente." },
      { key: "materials", label: "Materiais comerciais que o agente pode enviar", type: "mediaList" },
      { key: "tone", label: "Tom de comunicação", type: "text", placeholder: "Usa o tom do agente se vazio" },
      { key: "maxMessages", label: "Limite de mensagens do agente", type: "number", default: 8, min: 1, max: 40 },
      { key: "replyTimeoutHours", label: "Esperar resposta por (horas)", type: "number", default: 24, min: 1, max: 720 },
      { key: "completionCriteria", label: "Critérios de conclusão", type: "textarea", placeholder: "Ex.: o cliente aceitou agendar uma demonstração." },
      { key: "handoffConditions", label: "Quando transferir para um humano", type: "textarea", default: "Pedido de atendimento humano, negociação de valores fora da base de conhecimento ou reclamação." },
    ],
  };
}

export const MODULES: ModuleDef[] = [
  // ── Gatilhos ──
  {
    type: "trigger.message_received",
    category: "trigger",
    label: "Cliente mandou mensagem",
    description: "Quando o contato envia uma mensagem no WhatsApp.",
    outputs: [{ id: "out", label: "Iniciar" }],
    fields: [
      { key: "keywords", label: "Mensagem que ativa o gatilho", type: "keywords", placeholder: "Ex.: quero saber mais", help: "Digite o que o cliente precisa mandar e tecle Enter. Pode cadastrar várias opções. Deixe vazio para ativar com qualquer mensagem." },
      { key: "match", label: "Como comparar", type: "select", default: "contains", options: [
        { value: "contains", label: "A mensagem contém a palavra ou frase" },
        { value: "exact", label: "A mensagem é exatamente igual" },
        { value: "starts", label: "A mensagem começa com a palavra ou frase" },
      ] },
      { key: "onlyFirstContact", label: "Só na primeira mensagem do contato", type: "boolean", default: false },
      { key: "existingLead", label: "Quem pode ativar", type: "select", default: "any", options: [
        { value: "any", label: "Qualquer contato" },
        { value: "existing", label: "Só quem já é lead no CRM" },
        { value: "new", label: "Só contatos novos" },
      ] },
      { key: "sources", label: "De onde veio o lead (opcional)", type: "multiselect", options: SOURCE_OPTIONS },
    ],
  },
  {
    type: "trigger.lead_created",
    category: "trigger",
    label: "Novo lead cadastrado",
    description: "Quando um lead entra no CRM.",
    outputs: [{ id: "out", label: "Iniciar" }],
    fields: [
      { key: "sources", label: "De onde veio o lead", type: "multiselect", options: SOURCE_OPTIONS, help: "Nenhuma marcada = vale para leads de qualquer origem." },
      { key: "requireWhatsapp", label: "Só leads com telefone", type: "boolean", default: true, help: "Sem telefone não dá para mandar mensagem." },
      { key: "city", label: "Filtrar por cidade (opcional)", type: "text", placeholder: "Ex.: Campinas", help: "Só inicia para leads desta cidade. Deixe vazio para todas." },
      { key: "niche", label: "Filtrar por ramo (opcional)", type: "text", placeholder: "Ex.: clínica odontológica", help: "Só inicia para leads deste ramo de atuação. Deixe vazio para todos." },
    ],
  },
  {
    type: "trigger.first_message",
    category: "trigger",
    label: "Primeira mensagem de um contato",
    description: "Quando alguém fala com você pela primeira vez.",
    outputs: [{ id: "out", label: "Iniciar" }],
    fields: [
      { key: "keywords", label: "Mensagem que ativa o gatilho", type: "keywords", placeholder: "Ex.: oi, vi o anúncio", help: "Digite o que o cliente precisa mandar e tecle Enter. Deixe vazio para ativar com qualquer primeira mensagem." },
      { key: "match", label: "Como comparar", type: "select", default: "contains", options: [
        { value: "contains", label: "A mensagem contém a palavra ou frase" },
        { value: "exact", label: "A mensagem é exatamente igual" },
        { value: "starts", label: "A mensagem começa com a palavra ou frase" },
      ] },
      { key: "createLead", label: "Cadastrar no CRM quem ainda não é lead", type: "boolean", default: true, help: "Desligado: só reage a leads já cadastrados." },
    ],
  },
  {
    type: "trigger.stage_changed",
    category: "trigger",
    label: "Lead mudou de etapa",
    description: "Quando o card entra em uma etapa do CRM.",
    outputs: [{ id: "out", label: "Iniciar" }],
    fields: [
      { key: "stageId", label: "Entrou na etapa", type: "stage", required: true },
      { key: "fromStageId", label: "Vindo da etapa (opcional)", type: "stage" },
    ],
  },
  {
    type: "trigger.tag_added",
    category: "trigger",
    label: "Lead recebeu etiqueta",
    description: "Quando uma etiqueta é adicionada ao lead.",
    outputs: [{ id: "out", label: "Iniciar" }],
    fields: [{ key: "tagId", label: "Etiqueta", type: "tag", required: true }],
  },
  {
    type: "trigger.no_reply",
    category: "trigger",
    label: "Lead sem responder",
    description: "Quando o lead não responde há um período.",
    outputs: [{ id: "out", label: "Iniciar" }],
    fields: [
      { key: "hours", label: "Sem resposta há (horas)", type: "number", default: 48, min: 1, max: 2160, required: true },
      { key: "stageId", label: "Somente na etapa (opcional)", type: "stage" },
    ],
  },
  {
    type: "trigger.manual",
    category: "trigger",
    label: "Início manual",
    description: "Você escolhe os leads e inicia.",
    outputs: [{ id: "out", label: "Iniciar" }],
    fields: [],
  },
  {
    type: "trigger.owner_assigned",
    category: "trigger",
    label: "Lead atribuído a responsável",
    description: "Quando o responsável do lead muda.",
    outputs: [{ id: "out", label: "Iniciar" }],
    fields: [{ key: "ownerId", label: "Responsável (opcional)", type: "member", help: "Vazio = qualquer responsável." }],
  },

  // ── Mensagens ──
  {
    type: "message.text",
    category: "message",
    label: "Enviar texto",
    description: "Mensagem de texto com variáveis.",
    outputs: OUT,
    fields: [{ key: "text", label: "Mensagem", type: "message", required: true, placeholder: "Olá, {{nome}}! Tudo bem?" }],
  },
  {
    type: "message.image",
    category: "message",
    label: "Enviar imagem",
    description: "Imagem com legenda opcional.",
    outputs: OUT,
    fields: [
      { key: "mediaId", label: "Imagem", type: "media", mediaKind: "IMAGE", required: true },
      { key: "caption", label: "Legenda", type: "message" },
    ],
  },
  {
    type: "message.audio",
    category: "message",
    label: "Enviar áudio",
    description: "Áudio da biblioteca de mídia.",
    outputs: OUT,
    fields: [
      { key: "mediaId", label: "Áudio", type: "media", mediaKind: "AUDIO", required: true },
      { key: "asVoice", label: "Enviar como mensagem de voz", type: "boolean", default: true, help: "Funciona melhor com arquivos .ogg (opus)." },
    ],
  },
  {
    type: "message.video",
    category: "message",
    label: "Enviar vídeo",
    description: "Vídeo com legenda opcional.",
    outputs: OUT,
    fields: [
      { key: "mediaId", label: "Vídeo", type: "media", mediaKind: "VIDEO", required: true },
      { key: "caption", label: "Legenda", type: "message" },
    ],
  },
  {
    type: "message.document",
    category: "message",
    label: "Enviar documento",
    description: "PDF ou outro arquivo.",
    outputs: OUT,
    fields: [
      { key: "mediaId", label: "Documento", type: "media", mediaKind: "DOCUMENT", required: true },
      { key: "caption", label: "Legenda", type: "message" },
    ],
  },
  {
    type: "message.location",
    category: "message",
    label: "Enviar localização",
    description: "Pino no mapa.",
    outputs: OUT,
    fields: [
      { key: "latitude", label: "Latitude", type: "number", required: true, min: -90, max: 90, placeholder: "-23.5505" },
      { key: "longitude", label: "Longitude", type: "number", required: true, min: -180, max: 180, placeholder: "-46.6333" },
      { key: "name", label: "Nome do local", type: "text" },
      { key: "address", label: "Endereço", type: "text" },
    ],
  },
  {
    type: "message.dynamic",
    category: "message",
    label: "Mensagem com variações",
    description: "Sorteia uma versão a cada envio.",
    outputs: OUT,
    fields: [
      { key: "variants", label: "Versões da mensagem", type: "messageList", required: true, help: "Uma versão é sorteada por lead: as mensagens não saem idênticas." },
      { key: "fallbackName", label: "Se o nome estiver vazio, usar", type: "text", default: "tudo bem" },
    ],
  },

  // ── Inteligência artificial ──
  aiConversation("ai.attendance", "Agente de atendimento", "ATTENDANCE", "Responde dúvidas com base no conhecimento.", "Atender o cliente, tirar dúvidas e entender o que ele precisa."),
  aiConversation("ai.sales", "Agente de vendas", "SALES", "Conduz a conversa até a venda.", "Apresentar a solução, gerar interesse e levar o cliente ao próximo passo da compra."),
  aiConversation("ai.follow_up", "Agente de follow-up", "FOLLOW_UP", "Retoma conversas paradas.", "Retomar o contato de forma leve e reabrir a conversa."),
  aiConversation("ai.objections", "Agente de objeções", "OBJECTIONS", "Contorna objeções treinadas.", "Entender a objeção do cliente e respondê-la com os argumentos da base de conhecimento."),
  aiConversation("ai.qualification", "Agente de qualificação", "QUALIFICATION", "Faz perguntas e qualifica.", "Descobrir se o cliente tem perfil, necessidade e momento para comprar."),
  {
    type: "ai.intent",
    category: "ai",
    label: "Classificar intenção",
    description: "Lê a resposta e escolhe o caminho.",
    dynamicOutputs: "intents",
    outputs: [],
    fields: [
      { key: "intents", label: "Caminhos por intenção", type: "multiselect", options: [...INTENTS], default: ["INTERESTED", "QUESTION", "PRICE_OBJECTION", "READY_TO_BUY", "NOT_INTERESTED"], required: true },
      { key: "replyTimeoutHours", label: "Se ainda não respondeu, esperar (horas)", type: "number", default: 24, min: 1, max: 720 },
      { key: "agentId", label: "Agente (opcional)", type: "agent", agentRole: "INTENT", help: "Sem chave de IA, a classificação usa palavras-chave." },
    ],
  },

  // ── Controle ──
  {
    type: "control.wait",
    category: "control",
    label: "Aguardar",
    description: "Espera um tempo ou um horário.",
    outputs: [
      { id: "done", label: "Tempo concluído" },
      { id: "replied", label: "Respondeu durante a espera" },
    ],
    fields: [
      { key: "mode", label: "Tipo de espera", type: "select", default: "duration", options: [
        { value: "duration", label: "Durante um período" },
        { value: "until_time", label: "Até um horário específico" },
      ] },
      { key: "amount", label: "Quantidade", type: "number", default: 2, min: 1, max: 10_000, showIf: { key: "mode", values: ["duration"] } },
      { key: "unit", label: "Unidade", type: "select", default: "hours", options: UNIT_OPTIONS, showIf: { key: "mode", values: ["duration"] } },
      { key: "time", label: "Horário", type: "time", default: "09:00", showIf: { key: "mode", values: ["until_time"] } },
      { key: "weekdays", label: "Dias da semana permitidos", type: "weekdays", help: "Vazio = todos os dias." },
      { key: "windowStart", label: "Janela de envio: das (hora)", type: "number", min: 0, max: 23, placeholder: "9" },
      { key: "windowEnd", label: "até (hora)", type: "number", min: 1, max: 24, placeholder: "18" },
      { key: "interruptOnReply", label: "Interromper a espera se o cliente responder", type: "boolean", default: true, help: "Ligado: a resposta segue pela saída \"Respondeu\". Desligado: a espera continua." },
    ],
  },
  {
    type: "control.condition",
    category: "control",
    label: "Condição",
    description: "Divide em sim ou não.",
    outputs: [
      { id: "true", label: "Sim" },
      { id: "false", label: "Não" },
    ],
    fields: [
      { key: "subject", label: "Verificar", type: "select", required: true, default: "stage", options: [
        { value: "stage", label: "Etapa do CRM" },
        { value: "tag", label: "Etiqueta" },
        { value: "interest", label: "Nível de interesse" },
        { value: "score", label: "Score" },
        { value: "has_reply", label: "Já respondeu alguma vez" },
        { value: "has_email", label: "Tem e-mail" },
        { value: "city", label: "Cidade" },
        { value: "niche", label: "Ramo" },
        { value: "custom_field", label: "Campo personalizado" },
        { value: "intent", label: "Última intenção identificada" },
      ] },
      { key: "stageId", label: "Etapa", type: "stage", showIf: { key: "subject", values: ["stage"] } },
      { key: "tagId", label: "Etiqueta", type: "tag", showIf: { key: "subject", values: ["tag"] } },
      { key: "interest", label: "Interesse", type: "select", options: [
        { value: "HIGH", label: "Alto" }, { value: "MEDIUM", label: "Médio" }, { value: "LOW", label: "Baixo" }, { value: "UNKNOWN", label: "Desconhecido" },
      ], showIf: { key: "subject", values: ["interest"] } },
      { key: "fieldKey", label: "Campo", type: "customField", showIf: { key: "subject", values: ["custom_field"] } },
      { key: "intent", label: "Intenção", type: "select", options: [...INTENTS], showIf: { key: "subject", values: ["intent"] } },
      { key: "operator", label: "Comparação", type: "select", default: "eq", options: [
        { value: "eq", label: "É igual a" }, { value: "neq", label: "É diferente de" }, { value: "contains", label: "Contém" },
        { value: "gt", label: "Maior que" }, { value: "lt", label: "Menor que" },
      ], showIf: { key: "subject", values: ["score", "city", "niche", "custom_field"] } },
      { key: "value", label: "Valor", type: "text", showIf: { key: "subject", values: ["score", "city", "niche", "custom_field"] } },
    ],
  },
  {
    type: "control.reply_router",
    category: "control",
    label: "Caminhos por palavra-chave",
    description: "Espera o cliente responder e segue pelo caminho da palavra que ele usou.",
    dynamicOutputs: "routes",
    outputs: [],
    fields: [
      {
        key: "routes",
        label: "Se o cliente falar…",
        type: "routes",
        required: true,
        help: "Cada caminho tem as palavras que o ativam. Vale o primeiro caminho, de cima para baixo, que tiver uma palavra na mensagem.",
        default: [
          { id: "r1", label: "Preço", keywords: ["preço", "valor", "quanto custa"] },
          { id: "r2", label: "Entrega", keywords: ["entrega", "frete", "prazo"] },
        ],
      },
      { key: "replyTimeoutHours", label: "Esperar a resposta por (horas)", type: "number", default: 24, min: 1, max: 720, help: "Sem resposta nesse prazo, segue por \"Sem resposta\"." },
    ],
  },
  {
    type: "control.split",
    category: "control",
    label: "Divisão de caminhos",
    description: "Distribui leads entre caminhos (teste A/B).",
    dynamicOutputs: "paths",
    outputs: [],
    fields: [{ key: "paths", label: "Caminhos e pesos", type: "paths", required: true, default: [{ id: "a", label: "Caminho A", weight: 50 }, { id: "b", label: "Caminho B", weight: 50 }] }],
  },
  {
    type: "control.wait_reply",
    category: "control",
    label: "Verificar resposta do cliente",
    description: "Espera o cliente responder.",
    outputs: [
      { id: "replied", label: "Respondeu" },
      { id: "timeout", label: "Não respondeu no prazo" },
    ],
    fields: [
      { key: "amount", label: "Esperar até", type: "number", default: 2, min: 1, max: 10_000, required: true },
      { key: "unit", label: "Unidade", type: "select", default: "hours", options: UNIT_OPTIONS },
    ],
  },
  {
    type: "control.replied",
    category: "control",
    label: "Verificar se o lead respondeu",
    description: "Confere sem esperar.",
    outputs: [
      { id: "yes", label: "Respondeu" },
      { id: "no", label: "Não respondeu" },
    ],
    fields: [{ key: "since", label: "Considerar respostas desde", type: "select", default: "last_message", options: [
      { value: "last_message", label: "A última mensagem enviada" },
      { value: "run_start", label: "O início desta automação" },
    ] }],
  },
  {
    type: "control.keywords",
    category: "control",
    label: "Verificar palavras-chave",
    description: "Procura palavras na última resposta.",
    outputs: [
      { id: "match", label: "Encontrou" },
      { id: "no_match", label: "Não encontrou" },
    ],
    fields: [
      { key: "keywords", label: "Palavras-chave", type: "keywords", required: true },
      { key: "matchMode", label: "Regra", type: "select", default: "any", options: [{ value: "any", label: "Qualquer uma" }, { value: "all", label: "Todas" }] },
    ],
  },
  {
    type: "control.intent",
    category: "control",
    label: "Verificar intenção da IA",
    description: "Usa a intenção já identificada.",
    dynamicOutputs: "intents",
    outputs: [],
    fields: [{ key: "intents", label: "Caminhos por intenção", type: "multiselect", options: [...INTENTS], required: true, default: ["INTERESTED", "NOT_INTERESTED"] }],
  },
  {
    type: "control.handoff",
    category: "control",
    label: "Transferir para atendente",
    description: "Passa a conversa para uma pessoa.",
    outputs: [],
    fields: [
      { key: "assigneeId", label: "Atendente", type: "member", help: "Vazio = responsável atual do lead." },
      { key: "note", label: "Recado para o atendente", type: "message", default: "{{nome}} está pronto para falar com uma pessoa." },
      { key: "createTask", label: "Criar tarefa na agenda", type: "boolean", default: true },
    ],
  },
  {
    type: "control.start_automation",
    category: "control",
    label: "Iniciar outra automação",
    description: "Encerra esta e inicia outra.",
    outputs: [],
    fields: [{ key: "automationId", label: "Automação", type: "automation", required: true }],
  },
  {
    type: "control.end",
    category: "control",
    label: "Finalizar automação",
    description: "Encerra o fluxo para o lead.",
    outputs: [],
    fields: [{ key: "outcome", label: "Resultado", type: "select", default: "completed", options: [
      { value: "completed", label: "Concluída" }, { value: "converted", label: "Convertido" }, { value: "lost", label: "Perdido" },
    ] }],
  },

  // ── CRM ──
  { type: "crm.stage", category: "crm", label: "Alterar etapa", description: "Move o card no Kanban.", outputs: OUT, fields: [{ key: "stageId", label: "Nova etapa", type: "stage", required: true }] },
  { type: "crm.add_tag", category: "crm", label: "Adicionar etiqueta", description: "Marca o lead.", outputs: OUT, fields: [{ key: "tagId", label: "Etiqueta", type: "tag", required: true }] },
  { type: "crm.remove_tag", category: "crm", label: "Remover etiqueta", description: "Tira uma etiqueta.", outputs: OUT, fields: [{ key: "tagId", label: "Etiqueta", type: "tag", required: true }] },
  {
    type: "crm.custom_field",
    category: "crm",
    label: "Atualizar campo personalizado",
    description: "Grava um valor no lead.",
    outputs: OUT,
    fields: [
      { key: "fieldKey", label: "Campo", type: "customField", required: true },
      { key: "value", label: "Valor", type: "message", required: true, help: "Aceita variáveis, como {{ultima_resposta}}." },
    ],
  },
  { type: "crm.note", category: "crm", label: "Adicionar observação", description: "Nota na ficha do lead.", outputs: OUT, fields: [{ key: "text", label: "Observação", type: "message", required: true }] },
  { type: "crm.owner", category: "crm", label: "Alterar responsável", description: "Define quem cuida do lead.", outputs: OUT, fields: [{ key: "ownerId", label: "Responsável", type: "member", required: true }] },
  {
    type: "crm.activity",
    category: "crm",
    label: "Registrar atividade",
    description: "Entra na linha do tempo do lead.",
    outputs: OUT,
    fields: [
      { key: "activityType", label: "Atividade", type: "select", required: true, default: "INTEREST_SHOWN", options: [
        { value: "INTEREST_SHOWN", label: "Demonstrou interesse" }, { value: "MEETING_SCHEDULED", label: "Reunião agendada" },
        { value: "PROPOSAL_SENT", label: "Proposta enviada" }, { value: "MESSAGE_SENT", label: "Contato realizado" }, { value: "REPLY_RECEIVED", label: "Resposta recebida" },
      ] },
      { key: "description", label: "Descrição", type: "message" },
    ],
  },
  { type: "crm.converted", category: "crm", label: "Marcar como convertido", description: "Move para Cliente convertido.", outputs: OUT, fields: [] },
  { type: "crm.lost", category: "crm", label: "Marcar como perdido", description: "Move para Perdido.", outputs: OUT, fields: [{ key: "reason", label: "Motivo", type: "message" }] },
];

export const MODULE_MAP = new Map(MODULES.map((m) => [m.type, m]));
export const TRIGGER_TYPES = MODULES.filter((m) => m.category === "trigger").map((m) => m.type);

/** Saídas de um módulo para a configuração atual (inclui as dinâmicas). */
export function outputsFor(type: string, config: Record<string, unknown>): OutputDef[] {
  const def = MODULE_MAP.get(type);
  if (!def) return [];
  const valueOf = (key: string) => config[key] ?? def.fields.find((f) => f.key === key)?.default;
  if (def.dynamicOutputs === "paths") {
    const raw = valueOf("paths");
    const paths = Array.isArray(raw) ? (raw as { id?: string; label?: string }[]) : [];
    return paths.filter((p) => typeof p?.id === "string").map((p) => ({ id: p.id!, label: p.label || p.id! }));
  }
  if (def.dynamicOutputs === "routes") {
    const raw = valueOf("routes");
    const routes = Array.isArray(raw) ? (raw as { id?: string; label?: string }[]) : [];
    return [
      ...routes.filter((r) => typeof r?.id === "string").map((r) => ({ id: r.id!, label: r.label?.trim() || "Caminho sem nome" })),
      { id: "other", label: "Outra mensagem" },
      { id: "no_reply", label: "Sem resposta" },
    ];
  }
  if (def.dynamicOutputs === "intents") {
    const raw = valueOf("intents");
    const chosen = Array.isArray(raw) ? (raw as string[]) : [];
    const outs = [...INTENTS.filter((i) => chosen.includes(i.value)).map((i) => ({ id: i.value, label: i.label })), { id: "OTHER", label: "Outra intenção" }];
    // A classificação espera a resposta; se ela não vier no prazo, sai por "Sem resposta".
    return def.type === "ai.intent" ? [...outs, { id: "no_reply", label: "Sem resposta" }] : outs;
  }
  return def.outputs;
}

/** Variáveis disponíveis nas mensagens ({{chave}}). Campos personalizados entram como {{campo.chave}}. */
export const VARIABLES = [
  { key: "nome", label: "Nome do lead" },
  { key: "primeiro_nome", label: "Primeiro nome" },
  { key: "empresa", label: "Empresa" },
  { key: "telefone", label: "Telefone" },
  { key: "email", label: "E-mail" },
  { key: "cidade", label: "Cidade" },
  { key: "ramo", label: "Ramo" },
  { key: "produto", label: "Produto de interesse" },
  { key: "responsavel", label: "Responsável" },
  { key: "etapa", label: "Etapa atual" },
  { key: "remetente", label: "Seu nome (remetente)" },
  { key: "servico", label: "Serviço oferecido" },
  { key: "ultima_resposta", label: "Última resposta do cliente" },
];
