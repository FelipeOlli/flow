/**
 * Tipos e contrato de acesso aos dados da secretária.
 *
 * Sem nenhum import de propósito: o mesmo arquivo é lido pelo servidor MCP
 * (que roda TypeScript direto pelo Node, sem resolver o alias "@/") e pelas
 * rotas da API. É importado sempre como `import type`, então nunca vira
 * dependência em tempo de execução.
 */

/** Evento no formato da API da secretária (derivado, não existe no Google). */
export interface EventoSecretaria {
  id: string;
  titulo: string;
  agenda: string;
  agenda_id: string;
  inicio: string;
  fim: string;
  dia: string;
  dia_inteiro: boolean;
  status: "aberto" | "concluido" | "cancelado" | "recusado";
  responsavel?: string;
  responsavel_email?: string;
  atualizado_em?: string;
  dias_em_aberto: number;
  descricao?: string;
  /** Local físico do evento (endereço). */
  local?: string;
  /** Link da videoconferência (Google Meet). */
  link_virtual?: string;
  importante: boolean;
  delegavel: boolean;
  recorrente: boolean;
  categoria?: string;
  pilar?: string;
  convidados: string[];

  // ── Só no detalhe (`listarEventoPorId`) ──
  /** Convidados com e-mail e resposta — o e-mail é o que edita a lista. */
  convidados_detalhe?: ConvidadoSecretaria[];
  /** Minha resposta ao convite, quando sou convidado. */
  minha_resposta?: RespostaConvite | "pendente";
  /** Linhas cruas da série (["RRULE:FREQ=WEEKLY;BYDAY=MO"]). */
  regra_recorrencia?: string[];
  /** "Semanalmente (seg) · Termina em 31/03/2027". */
  recorrencia_resumo?: string;
  /** Próximo passo do plano de etapas, se houver. */
  proximo_passo?: string | null;
  /** "2 de 5 etapas concluídas", se houver plano. */
  progresso_etapas?: string;
}

export interface ConvidadoSecretaria {
  email: string;
  nome?: string;
  resposta: RespostaConvite | "pendente";
}

export type RespostaConvite = "aceito" | "talvez" | "recusado";

export interface Pagina<T> {
  dados: T[];
  paginacao: { total: number; limite: number; offset: number };
}

export interface AgendaSecretaria {
  id: string;
  nome: string;
  cor: string | null;
}

export interface ParamsListarEventos {
  /** Texto livre (título, descrição, local), sem acento/maiúscula. */
  busca?: string;
  de?: string;
  ate?: string;
  agenda?: string;
  status?: string;
  limite?: number;
  offset?: number;
  incluirFeriados?: boolean;
}

export interface ParamsListarProximos {
  minutos: number;
  limite?: number;
  offset?: number;
  incluirFeriados?: boolean;
}

export interface ParamsListarEmAberto {
  diasParado: number;
  limite?: number;
  offset?: number;
  incluirFeriados?: boolean;
}

export interface ParamsListarPorResponsavel {
  pessoa: string;
  limite?: number;
  offset?: number;
  incluirFeriados?: boolean;
}

/**
 * De onde as ferramentas do MCP tiram os dados.
 *
 * Duas implementações:
 * - **HTTP** (padrão): fala com a API REST do Flow. É o que o servidor stdio
 *   usa — ele roda fora do app e só conhece a API.
 * - **Direto**: chama a lógica da secretária dentro do próprio processo do
 *   app, sem passar por rede. É o que a rota `/mcp` usa — assim não depende
 *   de porta, DNS nem proxy dentro do container.
 */
export interface SecretariaBackend {
  listarAgendas(): Promise<{ agendas: AgendaSecretaria[] }>;
  listarEventos(params: ParamsListarEventos): Promise<Pagina<EventoSecretaria>>;
  listarProximos(params: ParamsListarProximos): Promise<Pagina<EventoSecretaria>>;
  listarEmAberto(params: ParamsListarEmAberto): Promise<Pagina<EventoSecretaria>>;
  listarPorResponsavel(params: ParamsListarPorResponsavel): Promise<Pagina<EventoSecretaria>>;
  listarEventoPorId(params: { id: string }): Promise<{ evento: EventoSecretaria }>;

  // Escrita (Fase 4) — só liberado com o token de escrita.
  criarEvento(params: ParamsCriarEvento): Promise<{ evento: EventoSecretaria }>;
  atualizarEvento(params: ParamsAtualizarEvento): Promise<{ evento: EventoSecretaria }>;

  /** Apaga o evento (exige escrita). */
  excluirEvento(params: ParamsExcluirEvento): Promise<{ apagado: true; id: string; titulo: string }>;

  // Convites (RSVP).
  listarConvites(): Promise<{ convites: ConviteSecretaria[] }>;
  responderConvite(params: ParamsResponderConvite): Promise<{ evento: EventoSecretaria; resposta: RespostaConvite }>;

  // Painéis da tela.
  obterEstatisticas(params: { ano?: number }): Promise<EstatisticasSecretaria>;
  listarCobranca(): Promise<CobrancaSecretaria>;
  listarContatos(): Promise<ContatosSecretaria>;

  // Cronograma em etapas do evento.
  obterEtapas(params: { id: string }): Promise<PlanoSecretaria>;
  definirEtapas(params: ParamsDefinirEtapas): Promise<PlanoSecretaria>;
  acaoEtapa(params: ParamsAcaoEtapa): Promise<PlanoSecretaria & { sugerirDividir: boolean }>;
}

export type StatusEtapaSecretaria = "pendente" | "em_andamento" | "concluida" | "pulada";
export type QuemFazEtapa = "usuario" | "delegado" | "visao";

export interface EtapaSecretaria {
  id: string;
  titulo: string;
  status: StatusEtapaSecretaria;
  quem: QuemFazEtapa;
  responsavel?: string;
  /** YYYY-MM-DD */
  previsto?: string;
  minutos?: number;
  adiamentos: number;
  concluidaEm?: string;
}

/** Plano de um evento. `etapas` vazio = evento ainda sem cronograma. */
export interface PlanoSecretaria {
  eventoId: string;
  meta?: string;
  prazo?: string;
  etapas: EtapaSecretaria[];
  atualizadoEm?: string;
  /** "3 de 7 etapas concluídas" */
  progresso: string;
  /** Único passo que deve aparecer no lembrete. */
  proximoPasso: EtapaSecretaria | null;
  /** Só quando há prazo/datas previstas. */
  ritmo?: { esperado: number; real: number; atrasado: boolean };
}

export interface ParamsDefinirEtapas {
  id: string;
  /** `null` remove. */
  meta?: string | null;
  /** YYYY-MM-DD. `null` remove. */
  prazo?: string | null;
  /** Lista completa e ordenada — substitui o plano atual. */
  etapas: Array<{
    id?: string;
    titulo: string;
    status?: StatusEtapaSecretaria;
    quem?: QuemFazEtapa;
    responsavel?: string;
    previsto?: string;
    minutos?: number;
    adiamentos?: number;
    concluidaEm?: string;
  }>;
}

export interface ParamsAcaoEtapa {
  id: string;
  etapaId: string;
  acao: "concluir" | "pular" | "adiar" | "iniciar";
  /** Só com `adiar` (YYYY-MM-DD). */
  novaData?: string;
}

/** Alcance da alteração em evento recorrente. */
export type Escopo = "esta" | "seguintes" | "todas";

export type PilarEvento = "trabalho" | "saude" | "familia" | "espiritualidade";
export type CategoriaEvento = "operacional" | "estrategico";

export type FrequenciaRecorrencia = "diaria" | "semanal" | "mensal" | "anual";
export type DiaSemana = "dom" | "seg" | "ter" | "qua" | "qui" | "sex" | "sab";

/**
 * Recorrência descrita em campos simples — o serviço monta a RRULE.
 * `ate` e `vezes` são exclusivos; sem nenhum dos dois, repete sem fim.
 * `rrule` (ex.: "FREQ=MONTHLY;BYDAY=2TU") é a saída para padrões que os
 * campos não cobrem e, quando vem, ignora os demais.
 */
export interface RecorrenciaSimples {
  frequencia?: FrequenciaRecorrencia;
  /** A cada N (dias/semanas/meses/anos). Padrão: 1. */
  intervalo?: number;
  /** Só faz sentido em `semanal`. */
  diasSemana?: DiaSemana[];
  /** Última data (YYYY-MM-DD), inclusiva. */
  ate?: string;
  /** Número total de ocorrências. */
  vezes?: number;
  rrule?: string;
}

export interface ParamsExcluirEvento {
  id: string;
  /** Padrão: "esta" (só a ocorrência). */
  escopo?: Escopo;
}

export interface ConviteSecretaria {
  /** Id da cópia onde a resposta é gravada (passe junto com `agenda_id`). */
  id: string;
  agenda_id: string;
  agenda: string;
  titulo: string;
  /** ISO com hora, ou YYYY-MM-DD em dia inteiro. */
  inicio: string;
  dia_inteiro: boolean;
  organizador?: string;
}

export interface ParamsResponderConvite {
  id: string;
  resposta: RespostaConvite;
  /** Agenda da cópia (vem de `listarConvites`). Sem ela, procura em todas. */
  agendaId?: string;
  /** Série recorrente: "todas" (padrão) responde a série; "esta", só a ocorrência. */
  escopo?: "esta" | "todas";
}

export interface EstatisticasSecretaria {
  ano: number;
  total: number;
  concluidos: number;
  /** % de concluídos no ano. */
  taxa: number;
  sequencia_atual: number;
  melhor_sequencia: number;
  melhor_dia: { dia: string; concluidos: number } | null;
  media_dias_para_concluir: number | null;
  por_mes: { mes: string; total: number; concluidos: number }[];
  pilares_semana: { pilar: string; horas: number; pct: number; dias_sem_atividade: number }[];
  /** Operacionais que se repetem em 3+ semanas — candidatos a delegar/automatizar. */
  operacional_repetitivo: { titulo: string; semanas: number }[];
}

export interface CobrancaSecretaria {
  total_atrasadas: number;
  pessoas: {
    nome: string;
    email?: string;
    atrasadas: number;
    vence_hoje: number;
    em_dia: number;
    itens: {
      evento: EventoSecretaria;
      prazo: string;
      situacao: "atrasada" | "vence_hoje" | "em_dia";
      dias_atraso: number;
    }[];
  }[];
}

export interface ContatosSecretaria {
  /** Nomes já usados como responsável — use a grafia exata daqui. */
  responsaveis: { nome: string; usos: number; ultimo_uso: string }[];
  convidados_frequentes: { email: string; nome?: string; vezes: number }[];
}

/** Plano de etapas na criação do evento (mesmo formato do `definirEtapas`). */
export type EtapasNaCriacao = Omit<ParamsDefinirEtapas, "id">;

export interface ParamsCriarEvento {
  titulo: string;
  /** Data do evento (YYYY-MM-DD). */
  data: string;
  /** Hora de início (HH:MM). Sem ela, o evento é de dia inteiro. */
  horaInicio?: string;
  /** Hora de término (HH:MM). Sem ela: 1 hora depois do início. */
  horaFim?: string;
  duracaoMinutos?: number;
  /** Nome ou id da agenda (padrão: principal). */
  agenda?: string;
  descricao?: string;
  /** Local físico do evento (endereço). */
  local?: string;
  /** Minutos de aviso. 0 = sem lembrete. */
  lembreteMinutos?: number;
  pilar?: PilarEvento;
  categoria?: CategoriaEvento;
  /** Tag D: tarefa delegável. Exclusivo com `categoria`. */
  delegavel?: boolean;
  /** Destaque com estrela. Independe das tags. */
  importante?: boolean;
  /** Nome de quem ficou responsável pela entrega. */
  responsavel?: string;
  /** E-mails dos convidados. */
  convidados?: string[];
  /** Recorrência: campos simples ou linhas cruas (["RRULE:FREQ=WEEKLY;BYDAY=MO"]). */
  recorrencia?: RecorrenciaSimples | string[];
  /** Meta, prazo e etapas já na criação. */
  etapas?: EtapasNaCriacao;
}

export interface ParamsAtualizarEvento {
  id: string;
  titulo?: string;
  data?: string;
  horaInicio?: string;
  horaFim?: string;
  /**
   * Converte o evento entre dia inteiro e horário fixo.
   *
   * `true` = dia inteiro (a data vem de `data`; o fim é exclusivo, dia
   * seguinte). `false` = horário fixo (a hora vem de `horaInicio`).
   * Exclusivo com `horaInicio`/`horaFim`.
   */
  diaInteiro?: boolean;
  /**
   * Duração em minutos (sem `horaFim`). Sem ela, uma mudança de hora mantém a
   * duração original do evento.
   */
  duracaoMinutos?: number;
  /**
   * Define/troca o padrão de repetição. Sempre atinge a série inteira (uma
   * ocorrência isolada não carrega RRULE própria).
   */
  recorrencia?: RecorrenciaSimples | string[];
  /** Encerra a repetição a partir desta ocorrência (as anteriores ficam). */
  removerRecorrencia?: boolean;
  descricao?: string;
  /** Local físico do evento (endereço). String vazia limpa. */
  local?: string;
  /** Agenda de destino — move o evento para outra agenda. */
  agendaDestino?: string;
  lembreteMinutos?: number;
  pilar?: PilarEvento;
  /** `null` remove a categoria. */
  categoria?: CategoriaEvento | null;
  /** Tag D: tarefa delegável. Exclusivo com `categoria`. */
  delegavel?: boolean;
  /** Destaque com estrela. Independe das tags. */
  importante?: boolean;
  responsavel?: string;
  /** Substitui a lista inteira de convidados (e-mails). `[]` remove todos. */
  convidados?: string[];
  /** Acrescenta convidados (e-mails), mantendo os atuais. */
  adicionarConvidados?: string[];
  /** Tira convidados (e-mails), mantendo os demais. */
  removerConvidados?: string[];
  /** "concluir" marca como concluído; "reabrir" desfaz a conclusão. */
  acao?: "concluir" | "reabrir";
  escopo?: Escopo;
}
