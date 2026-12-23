# CLAUDE.md — Flow Calendar

Arquivo de contexto para o assistente Claude Code. Leia inteiro antes de qualquer sessão.

---

## 1. Stack Completa e Versões

| Camada | Tecnologia | Versão |
|--------|-----------|--------|
| Framework | Next.js (App Router) | 14.2.29 |
| Linguagem | TypeScript | 5.x |
| UI | React | 18.x |
| Estilo | Tailwind CSS | 3.4.1 |
| Auth | NextAuth v5 beta | 5.0.0-beta.25 |
| Calendar API | googleapis | 144.0.0 |
| Datas | date-fns + date-fns-tz | 3.6.0 / 3.1.3 |
| Agendamento | node-cron | 3.0.3 |
| Imagens | sharp | 0.34.5 |
| Runtime | Node.js | 20 (Alpine no Docker) |
| Deploy | Docker + EasyPanel | — |
| Banco de dados | **Nenhum** (file-based token store) | — |
| Timezone padrão | America/Sao_Paulo | via ENV |

**Variáveis de ambiente obrigatórias:**
```env
NEXTAUTH_URL=https://yourdomain.com
NEXTAUTH_SECRET=<openssl rand -base64 32>
AUTH_USERNAME=admin
AUTH_PASSWORD=suasenha
AUTH_USER_EMAIL=seuemail@gmail.com
GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-xxxxx
CRON_SECRET=<openssl rand -base64 32>
DEFAULT_TIMEZONE=America/Sao_Paulo
```

**Variáveis opcionais (notificações):**
```env
# Web Push (PWA) — gere com: npx web-push generate-vapid-keys
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:seuemail@gmail.com

# Telegram — bot via @BotFather; chat_id via /getUpdates
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
```

---

## 2. Estrutura de Pastas

```
flow/
├── Dockerfile                    # Multi-stage Alpine, output standalone
├── docker-compose.yml            # Dev/prod compose com volume flow-data
├── next.config.mjs               # output: standalone, serverExternalPackages: [node-cron]
├── tailwind.config.ts
├── tsconfig.json                 # path alias @/* → ./src/*
│
└── src/
    ├── instrumentation.ts        # Hook de startup Next.js → chama initCron()
    ├── middleware.ts             # Protege todas as rotas exceto /sign-in, /api/auth/*, /api/health
    ├── auth.ts                   # Config NextAuth: Credentials + Google OAuth, refresh automático
    │
    ├── app/
    │   ├── layout.tsx            # Root layout (metadata, PWA, lang pt-BR)
    │   ├── page.tsx              # Redirect "/" → "/today"
    │   ├── globals.css
    │   ├── (app)/                # Grupo protegido por auth
    │   │   ├── layout.tsx        # Verifica sessão, redireciona se expirada
    │   │   └── today/
    │   │       └── page.tsx      # force-dynamic — renderiza CalendarView
    │   ├── (auth)/
    │   │   └── sign-in/page.tsx  # Formulário login (Credentials + botão Google)
    │   └── api/
    │       ├── auth/[...nextauth]/route.ts   # Handlers NextAuth
    │       ├── health/route.ts              # GET { status: "ok" } — sem auth
    │       ├── google-status/route.ts       # GET — verifica se tokens existem
    │       ├── calendars/route.ts           # GET — lista calendários graváveis
    │       ├── tasks/
    │       │   ├── route.ts                 # GET (por dia/range/busca) · POST (criar)
    │       │   └── [eventId]/route.ts       # PATCH (editar/completar/mover) · DELETE
    │       └── cron/
    │           ├── migrate/route.ts         # POST — migração manual e automática
    │           └── migrate/status/route.ts  # GET — status + config da automação
    │
    ├── components/
    │   ├── calendar/
    │   │   ├── CalendarView.tsx   # Componente principal (client) — toda a lógica de estado
    │   │   ├── DayView.tsx        # View dia: grid / lista / agenda (por calendário)
    │   │   ├── WeekView.tsx       # View semana: grid / lista
    │   │   ├── ThreeDayView.tsx   # View 3 dias: grid / lista
    │   │   ├── MonthView.tsx      # View mês: chips por dia
    │   │   ├── EventPopover.tsx   # Popover de detalhe/edição do evento
    │   │   └── calendarLayout.ts  # Funções de layout (timeToY, computeLayout, etc.)
    │   └── tasks/
    │       ├── TaskBlock.tsx      # Bloco de evento no grid (drag & drop)
    │       ├── TaskItem.tsx       # Item de evento na lista
    │       ├── TaskList.tsx       # Lista de eventos
    │       ├── TaskForm.tsx       # Formulário de criação
    │       └── DateHeader.tsx     # Cabeçalho de data + botão de migração
    │
    ├── lib/
    │   ├── google-calendar.ts    # Wrapper completo da Google Calendar API
    │   ├── migration.ts          # Lógica de migração de eventos
    │   ├── cron.ts               # Agendamento node-cron + catch-up na reinicialização
    │   ├── migration-status.ts   # Estado em memória da última migração
    │   ├── timezone.ts           # Utilitários de timezone (Intl-based, sem lib externa)
    │   ├── token-store.ts        # Persistência de tokens OAuth em arquivo
    │   ├── recurrence-format.ts  # RRULE → texto em português
    │   └── colors.ts             # Cores de eventos (lighten, surface color)
    │
    └── types/
        ├── task.ts               # FlowTask, CreateTaskInput, UpdateTaskInput, etc.
        └── next-auth.d.ts        # Extensões de tipo: accessToken, refreshToken, error
```

---

## 3. Decisões Técnicas Importantes — NÃO REVERTER

### Auth
- **NextAuth v5 beta com Credentials**: Google OAuth é usado **apenas** para acessar a API do Calendar, não para login. O login é feito com usuário/senha via variáveis de ambiente (`AUTH_USERNAME` / `AUTH_PASSWORD`).
- **Tokens salvos em arquivo**: `/app/data/.token-store.json`. Não há banco de dados. O volume Docker `/app/data` é obrigatório para persistência entre reinicializações.
- **Refresh automático com buffer de 5 minutos**: `getValidAccessToken()` verifica expiração antes de cada chamada à API.

### Google Calendar
- **`minAccessRole: "reader"`** em `listCalendarEntries`: A migração usa `reader` (não `writer`) para enxergar todos os calendários, incluindo os compartilhados como `ti@cfcontabilidade.com`. Não reverter para `writer`.
- **`singleEvents: true`** em todas as listagens: Eventos recorrentes são expandidos individualmente.
- **Série recorrente em agenda só convidada**: o Google aceita o `patch` da RRULE vindo de quem não organiza (`organizer.self` ausente) mas **ignora em silêncio** — não dá pra encurtar a série. `agendaOrganizaEvento()` (`google-calendar.ts`): no `deleteEvent` com "seguintes", convidado remove a **série inteira** daquela agenda (decidido com o Felipe, perde o histórico).
- **Guarda de convidado (`ErroAgendaConvidada`)**: o Flow recusa **antes** o que o Google ignoraria — mudar/encerrar a repetição, editar "esta e as seguintes", mudar convidados e mover "seguintes" entre agendas. Secretária → **409** com a explicação; tela → a rota `/api/tasks/[id]` devolve `{ error: "AgendaConvidada", mensagem }` (409) e o popover mostra a `mensagem` (antes: "Erro ao salvar alterações").
- **Deduplicação da listagem é por série + ocorrência** (`iCalUID|originalStartTime`), em `fetchAllCalendarsEvents`. As ocorrências de uma série têm o **mesmo** `iCalUID` (verificado na API) — deduplicar só pelo `iCalUID` (como era desde 2026-06-12) guardava uma ocorrência por série na janela: evento diário aparecia 1× na semana, semanal 1× no mês, na tela e no MCP. **Não voltar pra chave só `iCalUID`.**
- **"Esta e as seguintes" mantém o fim da série**: a série nova herda o `UNTIL` original e recebe `COUNT` = ocorrências que faltam (`contarOcorrenciasAte`). Antes os dois eram descartados e a série nova virava infinita. No `moverEventoParaAgenda`, o `UNTIL` do corte saía sem o `T` (`20261215235959Z`, RRULE inválida) — corrigido.
- **Completion via extended properties + colorId**: `flowCompleted: "true"` em `extendedProperties.private` + `colorId: "2"` (verde). A cor original é salva em `flowOriginalColorId` para restauração ao desmarcar.
- **All-day events usam `date` prefix** (não `dateTime`): Evita UTC drift em fusos como America/Sao_Paulo. `getTaskGridDateKey()` extrai o prefixo literal da string.

### Timezone
- **Nunca usar `new Date("YYYY-MM-DD")` direto**: Causa UTC drift. Sempre usar `getDateKeyInTimeZone()` ou `zonedDateTimeToUtc()`.
- **Fix crítico em `getTimeZoneOffsetMs()`**: Alguns runtimes Node.js (Docker Alpine) retornam `"24"` para meia-noite no Intl.DateTimeFormat com `hour12: false`. O código normaliza com `% 24`. NÃO remover este `% 24`.
- **dateKey format**: `YYYY-MM-DD` como string. Sempre passar pelo `isDateKey()` antes de parsear.

### Migração
- **Filtro automático (cron)**: `MIGRATION_AUTO_FILTER = { includeCompletedTimed: false, includeAllDay: false }`. Só move eventos com horário não concluídos.
- **Filtro manual (UI)**: `MIGRATION_MANUAL_DEFAULT_FILTER = { includeCompletedTimed: true, includeAllDay: true }`.
- **Estado da migração em memória**: `migration-status.ts` guarda o último resultado. Reset ao reiniciar o processo.
- **Arquivo de estado do cron**: `/app/data/.migration-cron-state.json`. Guarda `lastRunDate` para catch-up ao reiniciar.

### Build & Deploy
- **`output: "standalone"`** no next.config.mjs: Necessário para Docker.
- **`serverExternalPackages: ["node-cron", "web-push"]`**: Ambos não podem ser bundled pelo webpack.
- **`experimentalInstrumentationHook: true`**: Habilita `instrumentation.ts` que inicializa o cron no startup.
- **EasyPanel**: Deploy via Dockerfile. Volume `/app/data` deve ser montado como persistente. Secrets injetados como variáveis de ambiente — nunca baked no build.
- **Deploy pelo MCP do EasyPanel foi removido (2026-11-04)**: o MCP `easypanel` (e as entradas `npx easypanel-mcp` do `~/.claude/settings.json`) foi excluído por não funcionar. **Não contar com `mcp__easypanel__trigger_deploy` / `list_instances` / `get_service` etc.** — as tools somem no próximo reinício do Claude Code. O deploy passa a ser feito pelo painel do EasyPanel (`source.autoDeploy: false`, então o push **não** dispara build) ou por `docker build` + `docker push` + redeploy manual.
- **Skill `easypanel-deploy` continua existindo** (`~/.claude/commands/easypanel-deploy.md` e `~/.claude/skills/Easypanel-deploy/`): é um gerador de Dockerfile/docker-compose/compose de infra, **não** depende do MCP — pode continuar sendo usada.
- **VAPID keys**: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — necessárias para Web Push. A chave pública é servida via `/api/push/vapid` (runtime), **não** via `NEXT_PUBLIC_` (que exigiria rebuild). NÃO usar `NEXT_PUBLIC_VAPID_PUBLIC_KEY` para este fim.

### Web Push + Telegram (notificações)
- **Service Worker**: `public/sw.js` — recebe push, exibe notificação nativa, abre `/today` no click.
- **Subscriptions em arquivo**: `/app/data/.push-subscriptions.json` — mesmo padrão do token-store. Sem banco de dados.
- **Deduplicação por arquivo**: `/app/data/.notified-today.json` — `{ date: "YYYY-MM-DD", ids: string[] }`. Chaves no formato `{id}@{startTime}#{minutos}` — inclui horário e minutos do lembrete para rearmar se o evento for reagendado ou o lembrete alterado. Limpa automaticamente ao virar o dia.
- **Lembrete configurável por evento** (`src/lib/reminder.ts`): `reminderMinutes` no `FlowTask`/`CreateTaskInput`/`UpdateTaskInput`, persistido em `extendedProperties.private.flowReminderMinutes` (`"none"` = sem lembrete, ausente = default 5 min). Escolhido no `TaskForm` (criação) e no `EventPopover` (edição), com opções pré-definidas (5/10/15/30min, 1h/2h/1dia) + campo "Outro…" em minutos. **Não** usa o `reminders` nativo do Google — o gatilho é só do notifier do Flow, para não duplicar aviso.
- **Gatilho por evento**: `sendDueNotifications()` busca eventos de hoje e amanhã (`shiftDateKey`) e dispara no minuto exato de `startTime - reminderMinutes` (janela ±1min, cron roda a cada minuto). Envia Web Push + Telegram simultaneamente. Evento sem `reminderMinutes` gravado usa o default de 5 min (comportamento antigo preservado).
- **Telegram**: `src/lib/telegram.ts` — `sendTelegramMessage()` via fetch nativo, lê `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID`. No-op silencioso se vars não configuradas. Funciona independente do Web Push (guards separados em `notifier.ts`).
- **Contexto do lembrete é por processo**: `pushEventContext`/`peekEventContext` (`telegram-bot/undo.ts`) vivem em memória; o notifier (cron) e o webhook são bundles distintos e **não compartilham** esse mapa. O webhook nunca deve assumir `calendarId: "primary"` — resolver com `getEventFromAnyCalendar`.
- **Cron de notificações**: a cada minuto em `cron.ts`, chama `sendDueNotifications()`. Exclui `isComplete`, `isCancelled`, `declined`. Erro 410/404 do push provider remove a subscription automaticamente.
- **Chave pública em runtime**: `push-client.ts` faz `GET /api/push/vapid` para obter a chave — não depende de build-time env vars.

### API da secretária (leitura)
- **Base**: `/api/secretaria/*` — API REST de leitura para a "secretária de IA" (Claude/MCP). Escreita só na Fase 4, com token separado.
- **Auth**: header `Authorization: Bearer <FLOW_API_TOKEN>` (env). 401 sem token ou com token errado; 503 se `FLOW_API_TOKEN` não estiver configurado. Comparação por `crypto.timingSafeEqual`.
- **Rate limit**: 120 req/min por IP, em memória (`src/lib/secretaria-auth.ts`). Log de acesso em `[SECRETARIA]` (method, path, status, duração, ip).
- **Rota fora do NextAuth**: `api/secretaria` está na allowlist do `src/middleware.ts` — a autenticação é o bearer, não a sessão.
- **Token do Google nunca sai do servidor**: a rota usa `getValidAccessToken()` (token-store). Quem consome a API nunca vê credencial do Google.
- **Endpoints**: `GET /agendas` · `GET /eventos?busca=&de=&ate=&agenda=&status=&limite=&offset=` · `GET /eventos/proximos?minutos=` · `GET /eventos/em-aberto?dias_parado=` · `GET /eventos/por-responsavel?pessoa=` · `GET /eventos/{id}` · `GET /convites` · `GET /estatisticas?ano=` · `GET /cobranca` · `GET /contatos` · escrita: `POST /eventos` · `PATCH /eventos/{id}` · `DELETE /eventos/{id}?escopo=` · `POST /eventos/{id}/rsvp`
- **Busca** (`busca=`): todas as palavras, sem acento/maiúscula, em título/descrição/local/agenda/responsável. Sem `de`/`ate`, a janela vira 180 dias pra cada lado.
- **Detalhe** (`GET /eventos/{id}`) traz a mais: `convidados_detalhe` (e-mail + resposta), `minha_resposta`, `regra_recorrencia` + `recorrencia_resumo`, `proximo_passo` + `progresso_etapas`. A listagem não traz (custaria uma ida ao Google por evento).
- **Estatísticas**: `calcularEstatisticas()` em `src/lib/stats.ts` — a rota `/api/stats` (tela) e a secretária usam a mesma função.
- **Formato do evento**: `id`, `titulo`, `agenda`, `agenda_id`, `inicio`, `fim`, `dia`, `dia_inteiro`, `status` (aberto|concluido|cancelado|recusado — derivado, não existe no Google), `responsavel`, `responsavel_email`, `atualizado_em`, `dias_em_aberto`, `descricao`, `local`, `link_virtual`, `importante`, `delegavel`, `recorrente`, `categoria`, `pilar`, `convidados`. Resposta: `{ dados: [...], paginacao: { total, limite, offset } }`.
- **`local` é o endereço físico; `link_virtual` é o link de videoconferência** — campos separados desde 2026-11-27. Antes, `local` devolvia o `hangoutLink` (o Meet), e o endereço do evento não era lido em lugar nenhum: o `location` do Google Calendar não era mapeado no `FlowTask`. Agora `mapEvent` lê `event.location` → `FlowTask.location`, e a secretária devolve `local` (endereço) + `link_virtual` (Meet).
- **Limites**: máximo 500 itens por página, janela máxima de 366 dias por consulta (acima disso, 400). Sem `de`/`ate`, o padrão é de 7 dias atrás a 60 dias à frente.
- **Feriados e datas comemorativas ficam de fora** por padrão (calendário "Feriados no Brasil" e afins) — mesmo critério do `/api/tasks/kanban`. Opt-in com `?incluir_feriados=true`. Sem isso, "Dia do Trabalho" e companhia entravam na lista de pendências e na cobrança.
- **Lógica pura** em `src/lib/secretaria.ts` (status derivado, filtros, paginação) — testável isolado.
- **Testes**: `npm run test:secretaria` — sobe o dev server com token de teste e exercita cada endpoint (token ausente/inválido, filtros, paginação, 400/404, portão de escrita, validação das tags). 91 testes, sem dependência nova (runner nativo do Node). Inclui `tests/movimentacao.test.mjs` (estratégia de movimentação, lógica pura, sem I/O).
- **Escrita (Fase 4)**: `POST /api/secretaria/eventos` e `PATCH /api/secretaria/eventos/{id}` — `titulo`, `data`, `horaInicio`, `horaFim`, `duracaoMinutos`, `agenda`, `descricao`, `local`, `agendaDestino`, `lembreteMinutos`, `pilar`, `categoria`, `delegavel`, `importante`, `responsavel`, `convidados`, `recorrencia`, `acao`. Exigem `FLOW_API_WRITE_TOKEN`.
- **`local` na escrita = endereço físico** (grava no `location` do Google). String vazia limpa o campo.
- **Recorrência na escrita** (`recorrencia`, MCP e REST): objeto `{ frequencia: diaria|semanal|mensal|anual, intervalo, dias_semana, ate, vezes, rrule }` — o serviço monta a RRULE (`montarRecorrencia()` em `secretaria-service.ts`). Lista crua (`["RRULE:..."]`) também é aceita. `ate` × `vezes` exclusivos; `dias_semana` só com semanal; `rrule` crua ignora os outros campos. `UNTIL` segue o tipo do início: data crua em dia inteiro, fim do dia **no fuso do app** em UTC em evento com hora. No `atualizar`, a recorrência é um `updateEvent` próprio com escopo `all` (atinge a série; transforma avulso em recorrente) — separado do patch geral pra não levar título/hora pra série toda. `remover_recorrencia: true` = esta ocorrência vira a última.
- **Duração na escrita** (`duracao_minutos`): no `criar`, alternativa a `horaFim`; no `atualizar`, muda o fim mantendo o início. Sem duração nem `horaFim`, **mudar a hora mantém a duração original** (antes caía em 1h). Exclusivo com `horaFim` e `diaInteiro: true`; em evento de dia inteiro exige `horaInicio`.
- **D/O/E são um slot só** (como o controle segmentado do popover): `categoria` (operacional/estrategico) e `delegavel` (tag D) são **mutuamente exclusivos**. `categoria` + `delegavel: true` na mesma chamada → 400, não sobrescrita silenciosa. Escolher a categoria desliga o D; marcar o D limpa a categoria. `importante` (estrela) é independente das três.
- **Validação**: valor não-booleano em `delegavel`/`importante` → 400 (não é ignorado em silêncio). Categoria fora do enum → 400 (antes, uma categoria inválida era apagada sem aviso).

### Secretária de IA (MCP + monitoramento)
- **Servidor MCP** com as mesmas ferramentas em dois transportes: **stdio** (`mcp/server.ts`, pro Claude Code/Desktop) e **HTTP** (`/mcp` no app, pro Claude no celular via conector do claude.ai). As ferramentas são compartilhadas em `src/lib/secretaria-mcp.ts` — um só lugar, sem duplicar.
- **17 ferramentas**: leitura — `listar_eventos` (com `busca`), `eventos_proximos`, `eventos_em_aberto`, `eventos_por_responsavel`, `listar_agendas`, `detalhe_evento`, `listar_convites`, `estatisticas`, `cobranca`, `contatos`, `etapas_evento`; escrita — `criar_evento`, `atualizar_evento`, `apagar_evento`, `responder_convite`, `definir_etapas`, `acao_etapa`. Config: `FLOW_API_URL` + `FLOW_API_TOKEN` (+ `FLOW_API_WRITE_TOKEN` para escrita).
- **Rota `/mcp`**: `WebStandardStreamableHTTPServerTransport` (SDK 1.32) em modo **stateless** (servidor+transporte novos por requisição) → o app pode reiniciar sem quebrar o conector. `server.connect(transport)` **antes** de `handleRequest` — sem isso a resposta sai vazia. Auth por `Authorization: Bearer <FLOW_API_TOKEN>` (mesmo token da API) e CORS liberado.
- **O `Accept` é normalizado antes do transporte**: o SDK exige `application/json` **e** `text/event-stream` no POST e responde 406 se faltar um dos dois — o conector do claude.ai reporta isso como "fetch failed". A rota ainda responde no formato que o cliente pediu (JSON ou SSE) e delega GET/DELETE ao transporte.
- **Backend direto no app**: as ferramentas do `/mcp` consultam a agenda no mesmo processo (`src/lib/secretaria-service.ts`), sem hop HTTP — dentro do container `localhost:3000` não é confiável. O servidor stdio usa o backend HTTP (roda fora do app). Regra única de negócio, dois caminhos.
- **Escrita (Fase 4)**: liberada só com `FLOW_API_WRITE_TOKEN`. Toda escrita exige `confirmar: true` — sem ele, a ferramenta devolve só a prévia e não grava.
- **`apagar_evento` existe desde 2026-12-23** (pedido do Felipe; antes ficava de fora por não ter volta). A prévia mostra dia, hora e agenda; a descrição manda pedir "pode apagar" explícito e preferir `concluir` pra tarefa feita.
- **Convidados na edição**: `adicionar_convidados`/`remover_convidados` (e-mails) ou `convidados` (substitui; exclusivo com os outros dois). `definirConvidados()` (`google-calendar.ts`) preserva o objeto de quem continua — o `updateEvent` mandava só o e-mail e zerava as respostas. Não envia e-mail de convite (sem `sendUpdates`), igual à tela.
- **`acao: "reabrir"`** desfaz a conclusão (`markEventIncomplete`, restaura a cor).
- **`responder_convite`**: passar o `agenda_id` do `listar_convites` (a cópia com o RSVP do Felipe). Série: grava no mestre e cai pra ocorrência se recusar — mesma regra do botão do Telegram.
- **`criar_evento` aceita `etapas`** (meta/prazo/etapas): o plano é validado **antes** de criar o evento, pra não sobrar evento sem plano.
- **Marcações nas ferramentas de escrita**: `delegavel` (tag D), `importante` (estrela) e `categoria` (O/E). O `inputSchema` descreve o que cada uma é e que `responsavel` (quem entrega) ≠ `delegavel` (tag de candidata a delegação permanente, que alimenta a Revisão Semanal). `categoria` e `delegavel` são mutuamente exclusivos — pedir os dois dá 400.
- **Mover entre agendas** (`agenda_destino` na `atualizar_evento`): o `events.move` do Google move **só eventos inteiros** — passar o id de uma ocorrência isolada de série recorrente dá **400**. Por isso a movimentação tem três caminhos, decididos por `decidirEstrategiaMovimentacao()` (`src/lib/movimentacao.ts`, lógica pura, testada isoladamente):
  - `mover` — evento sem série: `events.move` direto.
  - `mover-serie` — escopo "todas" (ou o id é o da própria série): `events.move` no **mestre**, que leva a série inteira.
  - `copiar-e-apagar` — escopo "esta" numa série: `events.insert` da ocorrência no destino + `events.delete` da ocorrência na origem. Preserva `location`, descrição, convidados e as marcações do Flow (`extendedProperties.private`).
  - `dividir-serie` — escopo "seguintes": trunca a série de origem com `UNTIL` no corte e cria a série nova no destino. O `COUNT` é recalculado (contando as ocorrências já passadas via `events.instances`), porque `COUNT` é relativo ao `DTSTART`.
  - Sem `escopo` explícito, a movimentação leva o **evento inteiro** (quem pede "mover a reunião semanal" quer a série, não uma ocorrência solta). As demais edições mantêm o padrão "esta ocorrência".
  - A agenda de destino é resolvida **antes** de qualquer edição (400 se não existir ou sem permissão de escrita) — senão a chamada deixaria alteração pela metade.
  - A UI (`/api/tasks/[eventId]` com `targetCalendarId`) usa a mesma função, então arrastar um recorrente entre agendas funciona igual pelo MCP.
- **Guarda da API**: `checkToken` aceita o token de leitura **ou** o de escrita; `guardSecretaria(req, startedAt, { exigirEscrita: true })` exige o de escrita. A API REST exige o prefixo `Bearer` — a rota `/mcp` é a única que aceita outras formas de header (limitação do conector do claude.ai).
- **Eventos de dia inteiro**: `createEvent` detecta início só-data (`YYYY-MM-DD`) e manda `start.date`/`end.date` (fim exclusivo = dia seguinte), como o Google espera.
- **Converter dia inteiro ↔ horário fixo exige PUT, não PATCH**: o Google recusa `events.patch` que troca `start.date` por `start.dateTime` (400 *"Invalid start time."*). O `updateEvent` tenta o PATCH e, só no erro de formato, refaz com `events.update` (PUT) — que substitui o evento inteiro, então o corpo atual é reenviado junto (`{...atual, ...requestBody}`), preservando título, descrição, local, convidados e `extendedProperties.private`. O PUT sem essa mesclagem apaga tudo.
- **`diaInteiro` no `atualizarEvento`**: `true` = dia inteiro (a data vem de `data`), `false` = horário fixo (a hora vem de `horaInicio`). Exclusivo com `horaInicio`/`horaFim` (400). `diaInteiro: false` sem `horaInicio` é 400 — não há hora a preservar num evento de dia inteiro.
- **A data de um evento de dia inteiro é literal**: `getTaskGridDateKey()` devolve o prefixo cru (`"2026-12-15"`), não `new Date()` (que entende como meia-noite UTC e escorrega pro dia anterior em São Paulo). O `atualizarEvento` usa esse helper pra `dataOriginal` — converter dia inteiro pra 09:00 mantém o dia certo.
- **Na UI, a data de dia inteiro também é literal**: `formatarDataDoEvento()` e `toLocalDatetimeInput()` (`src/components/calendar/eventDate.ts`) montam a data em UTC ao meio-dia. Sem isso, o popover anunciava o evento no dia anterior. `getTaskGridDateKey()` (grade) e o helper (exibição) resolvem o mesmo problema em camadas diferentes — a grade posiciona, o helper formata.
- **O toggle "Tipo" da tela converte o evento**: o `EventPopover` e o `TaskForm` mandam data crua (`"YYYY-MM-DD"`, fim exclusivo) pro dia inteiro e ISO pro horário fixo. O `updateEvent` traduz a troca de formato em PATCH → PUT sozinho.
- **`/mcp` está fora do middleware NextAuth** (igual a `/api/secretaria`) — a rota faz a própria checagem do bearer.
- **No celular**: em claude.ai, *Settings → Connectors → Add custom connector* → URL `https://flow.sitecnologia.tec.br/mcp`, autenticação **Sem login**, cabeçalho `authorization` = `Bearer <FLOW_API_WRITE_TOKEN>`. Exige **plano pago**. O app do celular usa os mesmos conectores da conta. Detalhes na seção 5.
- **Node roda o TS direto** (type stripping, Node 22.18+). Sem build — mas o `node --experimental-strip-types` **não aceita parameter properties** (`constructor(public x: number)`) nem enums. Imports entre arquivos do MCP precisam da extensão `.ts` (o `tsconfig.json` do app exclui `mcp/` por causa disso).
- **Dependências do MCP ficam na raiz** do `package.json` (SDK + zod); `mcp/package.json` só marca `"type": "module"`.
- **Monitoramento roda dentro do Flow** (decidido com o Felipe), não no n8n: o app já tem cron, Telegram e Web Push.
- **Quatro avisos** (`src/lib/secretaria-monitor.ts`, roda a cada minuto pelo cron):
  1. **Proximidade** — 1 dia antes, 1 hora antes, 10 min antes (janela de ±2 min).
  2. **Cobrança** (diária, 08:00) — delegações atrasadas, escalonando em 3/7/14 dias.
  3. **Resumo da manhã** (diária, 07:30) — o dia por agenda + conflitos de horário.
  4. **Fechamento do dia** (diário, 20:00) — pendências e o que vem amanhã.
- **Atraso é medido por `dias_em_aberto`** (computeDaysOpen/openSince), **não pela data do evento** — a migração noturna empurra as pendências pra hoje todo dia, então a data nunca "vence".
- **Janelas por agenda** (`src/lib/secretaria-regras.ts`): CF só em horário comercial (dias úteis), Pessoal fora do expediente, SI/DevPoint/YFLume o dia todo. Silêncio padrão 21:30→07:00. Tudo por env (ver `.env.example`).
- **Disparo manual** pra teste: `POST /api/cron/secretaria` com `{"qual":"resumo|cobranca|fechamento|proximidade"}` e `{"dryRun":true}` devolve o texto sem enviar.
- **Uma única ida ao Google por minuto**: o cron busca hoje+amanhã uma vez e entrega a mesma lista pro notifier e pra secretária (dobrar as buscas estourou o rate limit da API do Google).

### Chaves de acesso da API e do MCP (painel "API e MCP")
- **Duas origens, uma lista só** (`src/lib/api-keys.ts`): as chaves de **ambiente** (`FLOW_API_TOKEN` = leitura, `FLOW_API_WRITE_TOKEN` = escrita) já aparecem **vinculadas** no painel sem cadastro — o valor continua só no ambiente; no arquivo ficam apenas os ajustes (nome, agendas, pausada). As **geradas no painel** guardam só o hash SHA-256 (`flw_…`); o valor aparece uma vez, na criação.
- **Estado**: `/app/data/.api-keys.json` (no .gitignore; override `API_KEYS_FILE` pra teste). O módulo não importa nada do app — o Node lê direto nos testes.
- **Agendas por chave**: `agendas: null` = todas; lista de ids = só essas. Aplicado no **serviço** (`secretaria-service.ts`: `restringir()`/`agendaPermitida()`), então vale igual pra REST e pro `/mcp`. Detalhe/edição de evento fora do escopo → **404** (não revela que existe); criar em agenda fora → **403**; sem `agenda` e sem acesso à principal → 400.
- **Chave de ambiente**: pode pausar, renomear e restringir agendas, **não** apagar nem girar pelo painel (troca a variável no EasyPanel).
- **Auth centralizada em `avaliarToken()`** (`secretaria-auth.ts`) — REST e `/mcp` usam a mesma. Pausada → 401 "Chave pausada no painel". Sem chave de escrita nenhuma → 503 (comportamento antigo).
- **Painel**: `src/components/dashboard/AcessoView.tsx` (botão de chave no header, `mode: "acesso"`); rotas `GET/POST /api/acesso` e `PATCH/DELETE /api/acesso/[id]` (sessão NextAuth, não bearer). "Último uso" gravado no máx. 1×/min por chave.
- **Fora do escopo** (monitores internos — Telegram, cron) não passam por chave: usam o token do Google direto.

### Delegação e cobrança
- **`delegateTo` é o responsável pela entrega**: `{ name, email }`, gravado em `extendedProperties.private` (`flowDelegateName` / `flowDelegateEmail`). **O nome é a chave**; o e-mail é opcional (só existe quando o responsável é um convidado do evento) e serve como info extra.
- **`isDelegable` é independente** — significa "pode ser delegado", não "foi delegado para X".
- **Marcação**: no `EventPopover` (edição) e no `TaskForm` (criação). Sugestões = convidados do evento (pelo nome) + os nomes já usados; o campo fica livre pra digitação.
- **Nomes já usados ficam registrados** em `/app/data/.delegate-contacts.json` (`src/lib/delegate-contacts.ts`) — contagem + última vez. Alimentados por `rememberDelegateName()` no `setEventDelegate`/`createEvent`. Lidos por `GET /api/delegates`.
- **Prazo = dia do início do evento**: evento de dia inteiro usa o prefixo literal da data, com hora usa o timezone (`getTaskGridDateKey`). Atrasado = `dueDateKey < hoje`; vence hoje = igual.
- **Painel de Cobrança**: `src/components/dashboard/CobrancaView.tsx`, alimentado por `GET /api/tasks/delegated` (180 dias atrás → 60 à frente). Recarrega toda vez que a aba é aberta. Agrupamento por nome normalizado (sem acento, minúscula) em `src/lib/delegation.ts`.
- **`extendedProperties.private` no `patch` do Google faz MERGE** (omitir mantém a chave; `null` remove). O helper `patchPrivateProps()` em `google-calendar.ts` faz GET e reenvia o mapa inteiro — não depender do merge.
- **Resumo diário no Telegram**: 08:00 em `cron.ts` → `sendDelegationDigest()`; dedup por dia em `/app/data/.delegation-digest-state.json`.

### Chegadas externas (convites e eventos de fora)
- **O que é**: avisa no Telegram + Web Push quando um evento aparece na agenda sem ser criado pelo Flow — alguém cria direto no Google Calendar, ou alguém adiciona o Felipe como convidado. A mensagem diz **em qual agenda** o evento caiu.
- **Módulo de lógica pura**: `src/lib/novos-eventos.ts` — sem imports (mesmo padrão de `secretaria-backend.ts`): o Node lê TS direto nos testes e não resolve caminho relativo sem extensão.
- **Orquestração**: `src/lib/novos-eventos-monitor.ts` — varre, decide e envia. Estado em `/app/data/.novos-eventos.json`.
- **Cron**: a cada 5 minutos, em `cron.ts`. Disparo manual: `POST /api/cron/novos-eventos` com `{"dryRun":true}` devolve as mensagens sem enviar nem gravar; `{"soConvites":true}` roda só a varredura de convites.
- **Duas varreduras, não uma**: a de **chegadas** (`listarEventosModificados()` — `updatedMin` + `orderBy: "updated"`, só o que mudou) e a de **convites pendentes** (`listarConvites()` — pergunta direto "em quais eventos eu tenho convite em aberto"). A segunda é obrigatória: a primeira **não** pega convite em aberto, porque quem adiciona o Felipe a um evento só muda o evento numa agenda, e o filtro de "já apareceu em agenda nenhuma" descarta — e, pior, no bootstrap todos os eventos viram vistos, então um convite que já estava pendente antes do monitor existir jamais seria avisado. **Não voltar a uma varredura só.**
- **Convites pendentes**: rodam a cada 30 minutos (cron separado) e também dentro do bootstrap. A chave é o `iCalUID` da série — cada série avisa uma vez só.
- **Duas listas de estado**: `registro` (por `iCalUID`, guarda em quais agendas o evento apareceu) e `convitesAvisados` (por `iCalUID`, as séries de convite já avisadas). São separadas de propósito: o `registro` serve pra distinguir "chegou" de "mudou de agenda" e engoliria o convite justamente quando ele é acionável.
- **Convite respondido libera a série**: `seriesRespondidas()` devolve as séries cujas ocorrências o usuário **todas** respondeu, e elas saem de `convitesAvisados` — assim um re-convite avisa de novo. Numa série recorrente com uma ocorrência respondida e outra pendente, a série **não** é liberada (senão o aviso voltaria a cada 30 min, pra sempre).
- **As duas varreduras são serializadas** por uma fila (`emFila()`): elas leem e escrevem o mesmo arquivo de estado, e os jobs de 5 e de 30 min caem no mesmo minuto — sem a fila uma sobrescreve a gravação da outra e o mesmo convite é avisado duas vezes.
- **Bootstrap**: na primeira execução, registra todos os eventos existentes como vistos (`listarTodosEventos()`) **sem avisar o histórico** — senão seria uma avalanche. Mas os **convites em aberto** são avisados mesmo no bootstrap: exigem resposta, e engoli-los perde a única informação acionável da agenda.
- **Identidade = `iCalUID`**, não o id do Google: as ocorrências de uma série recorrente têm ids diferentes a cada semana, mas o `iCalUID` é o mesmo da série. Sem isso, entrava um aviso novo toda semana.
- **Registro**: por `iCalUID`, guarda **em quais agendas** o evento já apareceu. Isso distingue "chegou" (nunca apareceu) de "mudou de agenda" (mesmo evento, outro lugar).
- **`organizer.self` NÃO é "o Felipe organizou"**: significa "o organizador é o dono **desta** agenda". Em agenda compartilhada, um evento de `ti@cfcontabilidade.com` vem com `self: true`. A comparação de organizador é sempre por e-mail.
- **Convite** = participante com o e-mail do usuário e `responseStatus: "needsAction"`. Em agenda compartilhada o participante com `self` é a conta da agenda — por isso a checagem é por e-mail, nunca por `self`.
- **E-mail do usuário**: `AUTH_USER_EMAIL`; se estiver vazio, usa o id da agenda `primary` (que é o e-mail da conta no Google) — `listarEmailDoUsuario()`.
- **Eventos do Flow são ignorados**: marcador `flowOrigem: "flow"` em `createEvent`. Além disso, qualquer marcador de interação (`flowPillar`, `flowImportant`, `flowDelegable`, `flowDelegateName`…) também exclui o evento — cobre os criados antes do `flowOrigem` existir. O `flowOpenSince` **não** conta: a migração carimba ele em todo evento pendente, inclusive nos de fora.
- **Evento de dia inteiro**: o Google devolve o início como data literal (`"2026-11-05"`), sem hora nem fuso. Passar por `new Date()` entende como meia-noite **UTC** — em São Paulo é 21h do dia anterior, e a mensagem anunciava o evento na data errada. `formatarDataDeDiaInteiro()` formata em UTC com meio-dia, que nunca atravessa a virada do dia.
- **`updatedMin` tem limite**: o Google responde **410 `updatedMinTooLongAgo`** com `updatedMin` muito antigo (≈30 dias) — e isso quebra a varredura inteira, não só o aviso. `NOVOS_EVENTOS_JANELA_HORAS` é limitado a 14 dias. A varredura de convites não sofre disso porque usa `timeMin`/`timeMax` (data do evento), que aceitam janela bem maior.
- **Falha de envio precisa ser visível**: `sendTelegramMessage()` e `sendPushNotification()` devolvem `boolean` (entregou ou não). Antes devolviam `void` e capturavam o erro internamente — o `catch` do monitor nunca disparava e o evento era marcado como visto **sem ninguém ter sido avisado**. Canal não configurado (sem VAPID, sem subscriptions, sem token) é no-op e devolve `true`: ausência de canal não é falha de envio.
- **`cronInitialized: false` no status da migração é falso negativo**: `instrumentation.ts` e os route handlers recebem cópias separadas do módulo `src/lib/cron.ts`, então a variável de módulo não é compartilhada. O cron roda normalmente (confirmado pelo log `[FLOW CRON]` no boot).
- **Push compartilhado**: `sendPushNotification()` foi extraído de `notifier.ts` para `src/lib/push-notifier.ts` e é reusado pelos dois.
- **Env**: `NOVOS_EVENTOS_JANELA_HORAS` (limitado a 14 dias), `NOVOS_EVENTOS_CONVITES_JANELA_DIAS` (padrão 90), `NOVOS_EVENTOS_AGENDAS_IGNORADAS` (padrão `feriado`), `NOVOS_EVENTOS_AVISAR_PROPRIOS` (`on` também avisa sobre eventos criados pelo próprio Felipe fora do Flow), `NOVOS_EVENTOS_ESTADO_FILE` (só dev).

### Etapas do evento (cronograma, meta e prazo)
- **Plano por evento em arquivo**: `/app/data/.etapas.json` (override `ETAPAS_FILE`), indexado pelo id do evento. **Não** vai em `extendedProperties.private`: o Google limita 1 KB por valor / 8 KB por evento e um plano com 7+ etapas estoura. Plano de ocorrência de série recorrente é por ocorrência (ids diferentes).
- **Lógica pura + store** em `src/lib/etapas.ts` (sem imports do app): `normalizarPlano`, `proximoPasso`, `progresso`, `ritmo`, `aplicarAcao`. Status: pendente | em_andamento | concluida | pulada. `quem`: usuario | delegado | visao. Segundo adiamento do mesmo passo devolve `sugerirDividir`.
- **Três portas, uma regra**: tela `GET/PUT/POST /api/etapas/[eventId]` (sessão NextAuth) · REST `GET/PUT/POST /api/secretaria/eventos/{id}/etapas` (PUT e POST exigem token de escrita) · MCP `etapas_evento`, `definir_etapas`, `acao_etapa` (escrita com `confirmar: true`). Evento fora das agendas da chave → 404.
- **UI**: `EtapasSection.tsx` no modo leitura do `EventPopover` (progresso, próximo passo com Feito/Adiar/Pular, edição com reordenar/dividir).
- **O "Visão" (WhatsApp/Telegram) não está neste repo**: o Flow só guarda e expõe o plano. Lembrete com "próximo passo" no Telegram do Flow ainda **não** foi ligado.

### UI
- **Dark theme fixo**: Toda a UI usa paleta Google Material Dark (`#202124`, `#2a2b2e`, `#3c4043`, `#e8eaed`, `#9aa0a6`).
- **Português brasileiro**: Todos os textos de UI, mensagens de erro, labels.
- **Faixa de "compromissos com participantes em aberto"** (`StaleGuestEventsPanel`, no `CalendarView`, acima do painel de concluídos, só ao ver hoje): evento com convidados não é levado pela migração e ficaria esquecido no dia original. A faixa busca os últimos 30 dias (`/api/tasks`), filtra pendentes com horário e `attendees.length > 0` (sem recusados/cancelados) e recarrega no boot, na virada do dia e ao fechar o popover.
- **Otimistic UI**: Complete/incomplete e migração atualizam o estado local antes da resposta da API, com revert em caso de erro.
- **Toast de erro**: `migrateResult` / `scheduleMigrateResultClear` reutilizado para erros de complete (`"Não foi possível salvar. Verifique o acesso ao calendário."`).

---

## 4. Comandos Docker Essenciais

### Desenvolvimento local
```bash
# Instalar dependências
npm install

# Rodar em dev (porta 3001)
npm run dev

# Build de produção
npm run build
```

### Docker
```bash
# Build da imagem
docker build -t flow-app .

# Rodar container com variáveis de ambiente
docker run -p 3000:3000 \
  -v flow-data:/app/data \
  -e NEXTAUTH_URL=http://localhost:3000 \
  -e NEXTAUTH_SECRET=xxx \
  -e AUTH_USERNAME=admin \
  -e AUTH_PASSWORD=senha \
  -e AUTH_USER_EMAIL=email@gmail.com \
  -e GOOGLE_CLIENT_ID=xxx \
  -e GOOGLE_CLIENT_SECRET=xxx \
  -e CRON_SECRET=xxx \
  -e DEFAULT_TIMEZONE=America/Sao_Paulo \
  flow-app

# Docker Compose
docker compose up -d
docker compose logs -f
docker compose down

# Ver logs do container em produção (EasyPanel)
docker logs <container_id> -f --tail 100

# Inspecionar volume de dados (tokens + cron state)
docker exec <container_id> cat /app/data/.token-store.json
docker exec <container_id> cat /app/data/.migration-cron-state.json
```

### Debug da migração
```bash
# Acionar migração manual via cURL (com CRON_SECRET)
curl -X POST https://yourdomain.com/api/cron/migrate \
  -H "Authorization: Bearer SEU_CRON_SECRET"

# Ver status da migração
curl https://yourdomain.com/api/cron/migrate/status

# Ver health
curl https://yourdomain.com/api/health

# Ver status do Google Calendar
curl https://yourdomain.com/api/google-status \
  -H "Cookie: <session-cookie>"
```

### TypeScript check
```bash
npx tsc --noEmit
```

---

## 5. Regra Obrigatória — Atualização de Sessão

**Ao final de TODA sessão de desenvolvimento**, adicionar uma entrada no histórico abaixo com:

```markdown
### YYYY-MM-DD
**O que foi feito:** resumo das mudanças
**Arquivos modificados:** lista de arquivos
**Decisões tomadas:** o que foi decidido e por quê
**Próximos passos:** o que ficou pendente ou foi sugerido
```

Manter as últimas 10 sessões. Sessões mais antigas podem ser condensadas em uma linha.

---

## 6. Última Sessão

### 2026-12-23 — 360 do MCP: busca, convites, apagar, painéis e correção da dedup de séries

**O que foi feito:** recorrência e duração na escrita (manhã, commit `07ad118`) e, depois, o 360: `busca` no `listar_eventos`; detalhe com convidados+resposta, regra de repetição e próximo passo; convidados e `reabrir` no `atualizar_evento`; `apagar_evento`; `listar_convites` + `responder_convite`; `estatisticas`; `cobranca`; `contatos`; `etapas` no `criar_evento`. Bugs: guarda de agenda convidada (409 explicado, também na tela), dedup de séries, `COUNT`/`UNTIL` no "seguintes", `T` do `UNTIL` no mover.

**Arquivos novos:** `src/lib/stats.ts` · `src/app/api/secretaria/{convites,estatisticas,cobranca,contatos}/route.ts` · `src/app/api/secretaria/eventos/[id]/rsvp/route.ts`
**Arquivos modificados:** `src/lib/google-calendar.ts` · `src/lib/secretaria-{backend,service,mcp}.ts` · `src/app/api/secretaria/eventos/route.ts` · `src/app/api/secretaria/eventos/[id]/route.ts` · `src/app/api/stats/route.ts` · `src/app/api/tasks/[eventId]/route.ts` · `src/components/calendar/{CalendarView,EventPopover}.tsx` · `tests/secretaria.test.mjs` · `CLAUDE.md`

**Verificação:** `tsc` limpo (app e mcp) · `npm run build` OK · `npm run test:secretaria` → 136/136 (contra o Google real: etapas+busca+apagar, convidados+reabrir, COUNT no "seguintes") · `tools/list` e chamadas reais pelo `/mcp` (17 ferramentas). `iCalUID` compartilhado entre ocorrências conferido direto na API. **Não testado:** guarda de convidado (precisa de série organizada por outra pessoa), mover "seguintes" entre agendas, `responder_convite` gravando de verdade, a tela no navegador.

**Decisões:** apagar liberado (pedido do Felipe) com prévia obrigatória; recusar com 409 em vez de "sucesso" silencioso em agenda convidada; dedup por série+ocorrência.

**Pendente:** commit + deploy (o `deployAppService` de 21/12 deu timeout e produção ficou no `fc04268`); conferir na tela que séries diárias/semanais agora aparecem todas; itens 7 (Revisão Semanal), 8 (Kanban) e 11 (migração manual) do 360 ficaram de fora.

---

### 2026-12-18 — Série recorrente não saía ao excluir "este e os seguintes"

**O que foi feito:** "START Professional" (semanal, TI CF) continuava na agenda após excluir as ocorrências futuras. Causa: a TI CF é só **convidada** (organizador `cfcontabilidadeioliveira@gmail.com`); o Google aceita o patch da RRULE com `UNTIL` mas ignora, e o Flow reportava sucesso. Agora, como convidado, "seguintes" apaga a série inteira da agenda; "desligar Repetir" como convidado dá erro. Removidas da TI CF (direto no Google, `sendUpdates: none`) as séries **START Professional** e **Lead Professional**.

**Arquivos modificados:** `src/lib/google-calendar.ts` (`agendaOrganizaEvento()`, `deleteEvent`, `removeRecurrence` no `updateEvent`) · `CLAUDE.md`

**Verificação:** `npx tsc --noEmit` limpo · séries confirmadas no Google sem ocorrências futuras. **Não testado** pela tela; sem commit/deploy.

**Decisões:** opção "remover a série inteira" (o Google não deixa convidado truncar) em vez de apagar ocorrências uma a uma ou recusar.

**Pendente:** commit + deploy; o erro do `removeRecurrence` aparece como falha genérica na UI; edição "seguintes" (`updateEvent`) como convidado tem o mesmo problema silencioso de RRULE.

---

### 2026-12-11 — Etapas do evento: base no Flow (meta, prazo, cronograma)

**O que foi feito:** base do documento "Flow: próximo passo e cronograma em etapas" (v1.1) no lado do Flow: plano por evento (meta, prazo, etapas com status/quem/data), progresso, ritmo e próximo passo; API para a tela e para a secretária; 3 ferramentas MCP; área de etapas no popover.

**Arquivos novos:** `src/lib/etapas.ts` · `src/app/api/etapas/[eventId]/route.ts` · `src/app/api/secretaria/eventos/[id]/etapas/route.ts` · `src/components/calendar/EtapasSection.tsx` · `tests/etapas.test.mjs`
**Arquivos modificados:** `src/lib/secretaria-backend.ts` · `src/lib/secretaria-service.ts` · `src/lib/secretaria-mcp.ts` · `src/components/calendar/EventPopover.tsx` · `.gitignore` · `CLAUDE.md`

**Verificação:** `tsc` limpo · `npm run build` OK · `npm run test:secretaria` → 114/114 (8 novos). **Não testado**: a tela no navegador e as rotas contra o Google real.

**Decisões:** arquivo em vez de `extendedProperties` (limite 8 KB); sem `any`; escrita no MCP exige `confirmar`.

**Pendente:** lembrete/cobrança do Telegram do Flow mostrando só o próximo passo; meta/prazo/etapas no `TaskForm` (criação); `proximo_passo` no `detalhe_evento`; resumo 8h30 com delegadas; tudo do lado do Visão.

---

### 2026-12-09 — Bot do Telegram concluía o evento na agenda errada

**O que foi feito:** ao responder "feito" a um lembrete no Telegram, o evento era concluído na agenda `primary` em vez da agenda de origem (ex.: TI CF Contabilidade). Causa: o contexto do lembrete (`pushEventContext`, em memória) é gravado no processo do cron (bundle do `instrumentation.ts`), e o webhook roda em outra cópia do módulo e não o enxerga. Sem contexto, `resolveEventRef` caía em `calendarId: "primary"`. Agora, sem contexto, a agenda vem de `getEventFromAnyCalendar`. `/concluir <id>` e a busca por id do NLP (`findEventsForTarget`) também deixaram de usar `getEventById` na agenda principal.

**Arquivos modificados:** `src/lib/telegram-bot/index.ts` · `src/lib/telegram-bot/commands.ts`

**Verificação:** `npx tsc --noEmit` limpo · build de produção OK no EasyPanel · produção no commit `0089388`. Auditoria só de leitura (120 dias) não achou concluído em agenda errada nem evento duplicado entre agendas; os 21 concluídos no primário são convites da Yasmim (legítimos). **Não testado** o clique real no Telegram após o deploy.

**Decisões:**
- Descartado mexer no `markEventComplete`/MCP/tela: todos já usam `events.patch` com o `calendarId` de origem; `patch` não troca evento de agenda.
- Não migrei nada: a auditoria não achou o que migrar.

**Pendente:**
1. Conferir no Telegram: responder "feito" a um lembrete de evento da TI CF e ver que fica na TI CF.
2. Risco latente: `getEventFromAnyCalendar` devolve o primeiro acerto; se o mesmo id existir em duas agendas (convite com cópia no primário), pode escolher a cópia errada.
3. `TaskList.tsx` é código morto e manda `isComplete` sem `calendarId`.
4. `next.config.mjs` usa `serverExternalPackages`, que o Next 14.2.29 não reconhece (o nome no 14 é `experimental.serverComponentsExternalPackages`); o build avisa em todo deploy.

---

### 2026-11-27 (b) — Converter evento de dia inteiro pra horário fixo (MCP)

**O que foi feito:** o Flow não conseguia converter um evento de dia inteiro pra horário fixo — o `atualizar_evento` com `hora_inicio` devolvia **500**, e a única saída era apagar o evento e recriá-lo.

A causa raiz não era o Flow, era o Google: **`events.patch` recusa trocar o formato do evento.** Um evento de dia inteiro tem `start.date` (`"2026-12-15"`, data literal); mandar `start.dateTime` no PATCH dá **400 *"Invalid start time."*** — e o inverso também. Só o `events.update` (PUT) aceita a conversão. Três mudanças:

1. **`updateEvent` tenta o PATCH e, só no erro de formato, refaz com PUT.** O caminho comum continua sendo uma chamada só (sem GET extra em toda edição). O PUT substitui o evento inteiro, então o corpo atual é reenviado junto (`{...atual, ...requestBody}`) — sem isso, título, descrição, local, convidados e `extendedProperties.private` (as marcações do Flow) seriam apagados.
2. **`montarStartEnd()` monta o par start/end no formato certo** — `date` pra dia inteiro, `dateTime` + `timeZone` pra horário. O `buildRequestBody` usava `dateTime` sempre.
3. **Corrigido o drift de data.** `new Date("2026-12-15")` é meia-noite **UTC** — em São Paulo, 21h do dia anterior. O `atualizarEvento` lia a data do evento de dia inteiro por esse caminho, então converter pra 09:00 jogava o evento no dia errado. Agora usa `getTaskGridDateKey()`, que devolve o prefixo cru (o mesmo motivo pelo qual ele existe).

Também entrou o parâmetro **`dia_inteiro`** na `atualizar_evento` (MCP) e `diaInteiro` na API REST: `true` vira dia inteiro, `false` vira horário fixo (exige `hora_inicio`, senão 400 — um evento de dia inteiro não tem hora a preservar). Exclusivo com `hora_inicio`/`hora_fim`.

**Arquivos modificados:** `src/lib/google-calendar.ts` (`montarStartEnd()`, `ehDataISO()`, `ehErroDeFormato()`, `patchAndMap` com fallback pro PUT, `thisAndFollowing` com o formato da série nova) · `src/lib/secretaria-service.ts` (`diaInteiro` + `getTaskGridDateKey` + validação de exclusividade) · `src/lib/secretaria-backend.ts` (`diaInteiro` no contrato) · `src/lib/secretaria-mcp.ts` (schema, prévia e descrição de `dia_inteiro`) · `tests/secretaria.test.mjs` (8 novos) · `CLAUDE.md`

**Verificação:** `npx tsc --noEmit` limpo · `npm run build` OK · `npm run test:secretaria` → **99/99**. O comportamento foi conferido **contra a API real do Google** (criar → converter → apagar, evento descartável na agenda principal): o PATCH com `dateTime` num evento de dia inteiro dá 400 *"Invalid start time."*; o PUT com o corpo mesclado preserva título, descrição, local, convidados, `colorId` e `extendedProperties.private`; funciona em instância de série (vira exceção só daquela ocorrência). E conferido **end-to-end pelo protocolo MCP** (initialize → `tools/call`): dia inteiro → `09:00–10:00` e de volta → dia inteiro, com a data correta.

**Decisões:**
- **Fallback no erro, não GET antecipado.** Descobrir o formato atual exigiria um GET antes de todo patch — latência e custo em toda edição. O PATCH primeiro mantém o caminho comum intacto; só a conversão paga o GET+PUT extra.
- **O PUT mescla o corpo atual.** Ele substitui o evento inteiro; sem reenviar os campos, a conversão apagaria os dados do evento. Era o detalhe que faria a "solução" parecer que funciona e na verdade corrompe.
- **`diaInteiro` explícito, em vez de overloaded.** Converter pra dia inteiro não tem como ser inferido ("sem hora" já significa "manter a hora original" na edição). Um parâmetro explícito deixa a intenção clara e dá erro 400 no conflito, em vez de precedência silenciosa.
- **A conversão com `escopo` mantém a semântica dos outros edits** ("esta" = só aquela ocorrência, "todas" = a série inteira) — testado nos dois.

**Pendente:** nada — a conversão na tela entrou na sessão seguinte (ver "2026-11-27 (c)").

---

### 2026-11-27 (c) — Conversão dia inteiro ↔ horário fixo na tela

**O que foi feito:** a conversão que a MCP já fazia, agora também na interface. O `EventPopover` (edição) e o `TaskForm` (criação/edição) ganharam um toggle **"Tipo: Horário fixo | Dia inteiro"**:

- Ligar "Horário fixo" num evento de dia inteiro sugere **09:00 às 10:00** na mesma data — que é o que a pessoa quer ao marcar "colocar às 9".
- Ligar "Dia inteiro" num evento com horário mantém a data e some com a hora.
- No modo dia inteiro, o campo vira um `<input type="date">` (só a data); no modo horário, segue o par início/fim de antes.

No caminho do save, dia inteiro vai como **data crua** ("YYYY-MM-DD") com fim **exclusivo** (dia seguinte) — é o formato que o Google aceita. Antes, o `TaskForm` mandava ISO sempre, então **editar um evento de dia inteiro por ele convertia o evento para horário fixo** (e o `EventPopover` não mandava horário nenhum, então a conversão era impossível).

**Também corrigido um bug de exibição:** o popover mostrava a data errada em evento de dia inteiro — *"quinta-feira, 14 de dezembro"* para um evento do dia 15. `format(new Date(task.startTime))` entende "2026-12-15" como meia-noite **UTC**, que em São Paulo é 21h do dia anterior. Agora a data de dia inteiro é montada em UTC ao meio-dia (`src/components/calendar/eventDate.ts`), o mesmo princípio do `getTaskGridDateKey()` que a grade do calendário já usava. O `TaskForm` tinha o mesmo drift nos campos de hora.

**Arquivos novos:** `src/components/calendar/eventDate.ts` (`formatarDataDoEvento()`, `toLocalDatetimeInput()`) · `tests/event-date.test.mjs` (7 testes)
**Arquivos modificados:** `src/components/calendar/EventPopover.tsx` (toggle de tipo, data de dia inteiro, `dateLabel` pelo helper) · `src/components/tasks/TaskForm.tsx` (toggle de tipo, save no formato certo, `toLocalDatetimeValue` com dia inteiro)

**Verificação:** `npx tsc --noEmit` limpo · `npm run build` OK · `npm run test:secretaria` → **106/106**. O payload exato que a UI monta foi testado **contra o Google real** (criar → converter → apagar): dia inteiro → `09:00–10:00` e o inverso, com título, descrição, local, convidados e `colorId` preservados; editar sem mexer na hora **não** converte. Os escopos de recorrência foram conferidos: "esta" converte só a ocorrência escolhida, "todas" converte a série inteira. A renderização foi verificada no SSR (página temporária, já removida): o toggle aparece nos dois formatos, o input de data vem com o valor certo e os campos de hora somem no modo dia inteiro.

**Um bug pré-existente encontrado (não corrigido):** no escopo "seguintes", a série nova perde o `COUNT` da RRULE e vira recorrência infinita — o `originalRRule` remove `COUNT=` e `UNTIL=`. Acontece igual numa edição de horário comum, sem conversão de formato, então **não é regressão desta sessão**. Fica anotado aqui.

**Pendente:** a captura por voz detecta `isAllDay` (o parser da Claude devolve o campo), mas o `TaskForm` ignorava — criava o evento com horário mesmo assim. O toggle novo resolve isso, mas convém conferir o fluxo de voz a partir do formulário.

---

### 2026-11-27 — Local do evento e movimentação entre agendas pelo MCP

**O que foi feito:** duas coisas que faltavam no Flow.

1. **O `location` do Google Calendar passou a ser lido.** Antes o campo não era mapeado em lugar nenhum: o endereço de um evento simplesmente não aparecia no app nem na API. Agora `mapEvent` lê `event.location` → `FlowTask.location`, e o campo aparece no popover (leitura e edição), no formulário de criação e na busca do `/api/tasks`. Na API da secretária, `local` passou a ser o **endereço** e o link de videoconferência foi separado em `link_virtual` — antes `local` devolvia o `hangoutLink` (o Meet), o que era enganoso.
2. **Mover evento entre agendas pelo MCP** (`agenda_destino` na `atualizar_evento`, `agendaDestino` na API REST). O `events.move` do Google move só eventos inteiros — passar o id de uma ocorrência isolada de série dá 400 — então a movimentação tem quatro caminhos, decididos por `decidirEstrategiaMovimentacao()` (`src/lib/movimentacao.ts`, lógica pura): mover direto, mover a série pelo mestre, copiar-e-apagar (só esta ocorrência) e dividir a série (esta e as seguintes, com `COUNT` recalculado).

**Arquivos novos:** `src/lib/movimentacao.ts` · `tests/movimentacao.test.mjs`
**Arquivos modificados:** `src/types/task.ts` (`location` em `FlowTask`/`CreateTaskInput`/`UpdateTaskInput`) · `src/lib/google-calendar.ts` (`mapEvent` lê `location`; `createEvent`/`updateEvent` gravam; `copyEventToCalendar` e `moverEventoParaAgenda` novos; `moveEventToCalendar` removido) · `src/lib/secretaria.ts` e `src/lib/secretaria-backend.ts` (`local` = endereço, `link_virtual` = Meet; `local` e `agendaDestino` na escrita) · `src/lib/secretaria-service.ts` (grava `location`, resolve a agenda de destino antes de editar, move no fim) · `src/lib/secretaria-mcp.ts` (schema e prévia de `local` e `agenda_destino`) · `src/app/api/tasks/[eventId]/route.ts` (usa `moverEventoParaAgenda`) · `src/app/api/tasks/route.ts` (busca inclui o local) · `src/components/tasks/TaskForm.tsx` · `src/components/calendar/EventPopover.tsx` · `tests/secretaria.test.mjs` · `CLAUDE.md`

**Verificação:** `npx tsc --noEmit` limpo · `npm run build` OK · `npm run test:secretaria` → **91/91** (6 novos de estratégia de movimentação, 4 novos de contrato/escrita). O teste de escrita cria um evento de verdade com `local` e **apaga direto pelo Google** no fim (a API da secretária não tem rota de delete, por decisão de projeto). **A movimentação não foi testada contra a agenda real** — o classificador bloqueou o script que criava/movia/apagava eventos nas agendas compartilhadas (TI CF, SI, DevPoint). A lógica de decisão está coberta por teste unitário; o I/O com o Google, não.

**Decisões:**
- **`local` virou endereço e `link_virtual` nasceu** — quebra o contrato da API para quem usava `local` esperando o link do Meet. Foi o certo: `local` era o nome natural do endereço, e o link de videoconferência merecia o próprio campo.
- **Sem `escopo`, a movimentação leva o evento inteiro.** Quem pede "mover a reunião semanal pra outra agenda" quer a série, não uma ocorrência solta. As outras edições mantêm o padrão "esta ocorrência".
- **A agenda de destino é resolvida antes de qualquer edição** — senão uma agenda inválida deixaria a alteração pela metade.
- **A estratégia de movimentação é lógica pura** (`src/lib/movimentacao.ts`), testável sem Google — o mesmo padrão de `novos-eventos.ts` e `secretaria-backend.ts`.
- **A UI passou a usar a mesma função** do MCP: antes, arrastar um recorrente entre agendas quebrava, porque a rota usava o `events.move` cru.

**Próximos passos:**
1. Testar a movimentação contra a agenda real (criar evento de teste, mover, conferir, apagar) — precisa de um evento descartável.
2. Conferir o local no popover e no formulário (`npm run dev`).
3. Deploy no EasyPanel (push não dispara build).

---

### 2026-11-22 — Painel "API e MCP": chaves e agendas compartilhadas

**O que foi feito:** área no app pra controlar o que a API e o MCP compartilham. Lista as chaves (as duas de ambiente já vinculadas), gera chaves novas (leitura ou escrita), define **quais agendas cada chave enxerga**, pausa, renomeia, gera novo valor e apaga (as do painel). Mostra a URL do MCP e da API.

**Arquivos novos:** `src/lib/api-keys.ts` · `src/app/api/acesso/route.ts` · `src/app/api/acesso/[id]/route.ts` · `src/components/dashboard/AcessoView.tsx` · `tests/api-keys.test.mjs`
**Arquivos modificados:** `src/lib/secretaria-auth.ts` (`avaliarToken`, principal, `registrarUso`) · `src/lib/secretaria-route.ts` (`agendasPermitidas` no ctx) · `src/lib/secretaria-service.ts` (filtro por agenda) · `src/app/mcp/route.ts` · `src/components/calendar/CalendarView.tsx` (botão + modo) · `.gitignore` · `.env.example` · `CLAUDE.md`

**Verificação:** `tsc` limpo · `npm run build` OK · `npm run test:secretaria` → 81/81 (10 novos) · contra a agenda real: chave restrita à YFLume viu 1 agenda e 1 evento (sem restrição: 5 agendas, 168 eventos); criar na DevPoint com ela → 403; `/api/acesso` sem sessão → 401. **Não conferido visualmente** o painel no navegador.

**Próximos passos:**
1. Deploy no EasyPanel (push não dispara build). Ao abrir o painel em produção, as duas chaves de ambiente devem aparecer sozinhas.
2. Conferir o painel no navegador (`npm run dev`).
3. O servidor stdio (`~/.claude.json`) continua com as chaves de ambiente; pra restringir agenda de um cliente, gerar chave no painel e trocar o token dele.

---

### 2026-11-04 (noite) — Remoção do MCP do EasyPanel

**O que foi feito:** o MCP `easypanel` foi **removido** por não funcionar. Ele aparecia na lista de tools (`mcp__easypanel__list_instances`, `trigger_deploy`, `get_service`, `get_deployment_logs`…) mas não operava de forma confiável — em sessões anteriores o `trigger_deploy` foi bloqueado pelo classificador e o deploy ficou pendente duas vezes.

**Onde ele estava configurado (três lugares, só um ativo):**

| Local | Entrada | Estado |
|-------|---------|--------|
| `~/.claude.json` → `mcpServers.easypanel` (escopo user) | `node /Users/suporte/Documents/2.Projects/easypanel-mcp-multi/dist/index.js` | **Era o ativo** — removido via `claude mcp remove easypanel -s user` |
| `~/.claude/settings.json` → `mcpServers.easypanel` | `npx easypanel-mcp` + token do painel `painel.sitecnologia.tec.br` | Removido |
| `~/.claude/settings.json` → `mcpServers.Devpoint` | `npx easypanel-mcp` + token do painel `5.78.98.30:3000` | **Mantido** — é outro painel, com nome e credencial próprios (ver "pendências") |

**Arquivos modificados:**
- `~/.claude.json` — entrada `easypanel` removida do escopo user (via `claude mcp remove easypanel -s user`).
- `~/.claude/settings.json` — bloco `mcpServers.easypanel` removido; o bloco `Devpoint` foi mantido.
- `CLAUDE.md` — esta entrada + a nota em "Build & Deploy" (seção 3).

**Nenhum arquivo do app Flow foi tocado.** Nenhuma mudança de código, nenhum teste, nenhum deploy.

**Verificação:** `claude mcp list` → só `flow-secretaria: … ✔ Connected` · `claude mcp get easypanel` → *"No MCP server named easypanel"* · `claude mcp get Devpoint` → *"No MCP server named Devpoint"* (o `Devpoint` do `settings.json` nunca chegou a ser registrado como servidor ativo — confirmando que aquele bloco já era config morta) · `~/.claude/settings.json` continua com JSON válido.

**Por que remover em vez de corrigir:** o `easypanel-mcp-multi` apontava para um build local (`dist/index.js`) com três instâncias hard-coded (Sintel, Devpoint, TropaDoFefe). O `easypanel-mcp` do npm (usado nas entradas do `settings.json`) é um pacote genérico que não expõe essas instâncias. Eram duas implementações diferentes do mesmo objetivo, nenhuma das duas confiável.

**Impacto no fluxo de deploy (o ponto que importa):** o deploy do Flow passa a ser **manual**. Antes dava para disparar pelo MCP; agora é pelo painel do EasyPanel ou por `docker build` + `docker push` + redeploy. Reforça o que já estava valendo: **`source.autoDeploy: false` — o push para o GitHub não dispara build.** production continua precisando de deploy explícito.

**Pendências (não feitas — perguntar antes de mexer):**
1. **`Devpoint`** em `~/.claude/settings.json` — mesma família (`npx easypanel-mcp`), apontando para outro painel (`http://5.78.98.30:3000`). Não é o MCP do Flow e nunca funcionou; foi mantido por ser uma configuração de painel diferente. Se não for mais usada, remover também.
2. **`easypanel-deploy`** — slash command (`~/.claude/commands/easypanel-deploy.md`) + skill (`~/.claude/skills/Easypanel-deploy/`). **Continuam funcionando**: são geradores de Dockerfile/docker-compose e não usam nenhuma tool do MCP (verificado por grep — zero referências a `mcp__easypanel__`). Não dependem da remoção.
3. **`easypanel-mcp-multi`** — o projeto em `/Users/suporte/Documents/2.Projects/easypanel-mcp-multi` continua no disco. Pode ser apagado se não houver planos de corrigir o build local.

**Nota de sessão:** as tools `mcp__easypanel__*` **continuam carregadas na sessão atual** (o servidor foi carregado no boot) — só saem no próximo reinício do Claude Code. Se uma tool do easypanel parecer "funcionar" agora, é resíduo da sessão, não da configuração.

**Próximos passos:**
1. Reiniciar o Claude Code para o `mcp__easypanel__*` sumir de vez.
2. Decidir o destino do bloco `Devpoint` e da pasta `easypanel-mcp-multi`.
3. Ao fazer o próximo deploy do Flow, lembrar: **push não é deploy** — o build precisa ser disparado no painel.

---

### 2026-11-04 (tarde) — Responder convite pelo botão no Telegram

**O que era:** convite em aberto era só **aviso**. O Felipe recebia "Yasmim te convidou" no Telegram e precisava abrir o app pra responder no Google Calendar. Agora a mensagem vem com botões (Aceitar / Talvez / Recusar) e o clique grava o RSVP no Google.

**O problema do botão:** o `callback_data` do Telegram tem limite de **64 bytes**, e `eventId` + `calendarId` não cabem. O botão carrega só um **token**; o par evento+agenda fica no arquivo `.convites-pendentes.json`.

**Por que arquivo, e não memória:** o aviso sai pelo **monitor** (cron, bundle do `instrumentation.ts`) e o clique chega pela **rota** (bundle da rota). São cópias diferentes do módulo — a memória de um não é visível pro outro (o mesmo cuidado já aplicado ao `src/lib/cron.ts`). O token é **hash determinístico** de `agenda|evento`: reavisar o mesmo convite reusa o botão em vez de duplicar a entrada.

**Escolha do alvo (o ponto que mais podia dar errado):** a resposta mora na cópia onde o Felipe é o participante **`self`** — a pessoal. A cópia da agenda compartilhada tem `self` na **conta da agenda**, então responder ali mudaria a presença de quem é dono dela. E `eventId` + `calendarId` vêm **sempre do mesmo par**: misturar o id de uma agenda com o id de outra dá "evento não encontrado".

**Recorrência:** a gravação vai no **master** da série (é onde o Google guarda o RSVP do participante) e propaga para todas as ocorrências. Se o Google recusar o master, cai pra ocorrência isolada. `resolveEventId()` (já existente) faz a resolução master↔ocorrência.

**`/convites`:** lista os pendentes, cada um com seus botões. Existe porque os 3 convites pendentes já foram avisados **sem** botões — e convite que ninguém vê não é respondido.

**Arquivos modificados:** `src/lib/novos-eventos.ts` (`AlvoRsvp`, `selecionarAlvoRsvp()`, `Chegada.rsvp`, `montarMensagem()` só promete os botões quando há alvo) · `src/lib/convites-rsvp.ts` (novo — registro em arquivo, token, teclado) · `src/lib/convites.ts` (novo — `listarConvitesComBotao()`, `responderConvite()`) · `src/lib/telegram-bot/convites.ts` (novo — clique e `/convites`) · `src/lib/telegram-bot/index.ts` (roteia `convite:` antes do fluxo de criação; comando `/convites`) · `src/lib/telegram-bot/commands.ts` e `src/lib/telegram.ts` (`/convites` no menu) · `src/lib/novos-eventos-monitor.ts` (`tecladoDaChegada()` no envio) · `tests/novos-eventos.test.mjs` (6 casos) · `.gitignore` · `CLAUDE.md`

**Verificação:** `npx tsc --noEmit` limpo · `npm run build` OK · `npm run test:secretaria` → **71/71** · contra a agenda real: os 3 convites pendentes (`Aniversário Miguel`, `Consulta obstetrícia Clínica`, `Pagar conta de luz`) apontam todos pra cópia com `self: true` + `needsAction`, e os 2 não-recorrentes **convergem com o alvo que o app web já usaria** (mesmo `eventId`/`calendarId`) · fluxo completo testado com evento descartável: token → registro → clique → RSVP gravado → propagado nas 3 instâncias → registro removido → 2º clique rejeitado · propagação master→instâncias e isolamento por ocorrência medidos na API real · o alvo do caso recorrente diverge do app web **de propósito**: o app resolve a série pra ocorrência de outubro (passada), o bot pra de novembro (a anunciada).

**Deploy:** commit `08f52e0` pushado. O **deploy em produção ficou pendente** — `source.autoDeploy: false` e o classificador bloqueou o `trigger_deploy` do EasyPanel (duas tentativas). Produção continua no `e18365f`, ou seja, **sem esta funcionalidade**.

**Próximos passos:**
1. **Deploy do `08f52e0`** no EasyPanel (o push não dispara build).
2. Depois do deploy, mandar `/convites` no Telegram — os 3 convites pendentes aparecem **com os botões**, mesmo tendo sido avisados sem eles.
3. Conferir o clique: aceita → o RSVP muda no Google e a mensagem vira "✅ Convite aceito" (os botões somem).

---

### 2026-11-04 — Convite em aberto nunca era avisado (a causa do "não chegou nada")

**Sintoma:** o aviso de chegada externa não chegou ao Telegram. A detecção estava certa — a varredura classificava os convites corretamente — mas o aviso nunca saía.

**Causa raiz:** a varredura de chegadas responde "o que **mudou**" na agenda. Um **convite em aberto** não passa por esse filtro: quem adiciona o Felipe a um evento só muda o evento numa agenda, e o filtro de "já apareceu em agenda nenhuma" descarta. Pior: no **bootstrap** todos os eventos são registrados como vistos, então um convite que já estava pendente antes do monitor existir jamais seria avisado. Foi exatamente o que aconteceu — 3 convites da Yasmim ficaram silenciosos (`Aniversário Miguel`, `Consulta marcada: Obstetrícia Clínica`, `Pagar conta de luz`).

**O que foi feito:** uma **segunda varredura**, que pergunta direto ao Google "em quais eventos eu tenho convite em aberto" (`listarConvites()`, por `timeMin`/`timeMax` e `singleEvents: true`), avisa cada série uma vez (chave = `iCalUID`) e roda a cada 30 min + dentro do bootstrap. O histórico continua entrando em silêncio — só o convite, que exige resposta, é avisado.

**Arquivos modificados:** `src/lib/novos-eventos.ts` (`selecionarConvitesPendentes()`, `seriesRespondidas()`, `formatarDataDeDiaInteiro()`) · `src/lib/novos-eventos-monitor.ts` (`monitorarConvitesPendentes()`, `convitesAvisados` no estado, fila `emFila()`, bootstrap que avisa convites) · `src/lib/google-calendar.ts` (`listarConvites()`) · `src/lib/cron.ts` (job de 30 min) · `src/lib/telegram.ts` e `src/lib/push-notifier.ts` (devolvem `boolean`) · `src/app/api/cron/novos-eventos/route.ts` (`soConvites`) · `tests/novos-eventos.test.mjs` (5 casos) · `CLAUDE.md`

**Outros três bugs corrigidos no caminho:**
1. **Data errada em evento de dia inteiro** — o Google devolve `"2026-11-05"` e `new Date()` entende como meia-noite UTC (21h do dia anterior em SP): a mensagem anunciava o evento na data errada.
2. **Falha de envio engolida** — `sendTelegramMessage()`/`sendPushNotification()` devolviam `void` e capturavam o erro internamente, então o `catch` do monitor nunca disparava e o evento era marcado como visto **sem ninguém ter sido avisado**. Agora devolvem `boolean` e o aviso só é registrado se algum canal entregou.
3. **`updatedMin` antigo quebra a varredura** — o Google responde 410 `updatedMinTooLongAgo` com janela ≳30 dias. `NOVOS_EVENTOS_JANELA_HORAS` agora é limitado a 14 dias.

**Decisões:**
- **Duas varreduras, não uma** — unificar seria voltar ao bug. Convite tem semântica própria (estado do RSVP), não é "chegada".
- **`convitesAvisados` separado do `registro`** — o `registro` diz "o evento já apareceu em agenda X"; misturar os dois engoliria o convite justamente quando ele é acionável.
- **Série com uma ocorrência respondida e outra pendente NÃO é liberada** — senão o aviso voltaria a cada 30 min, pra sempre.
- **As duas varreduras serializadas por fila** — os jobs de 5 e de 30 min caem no mesmo minuto e sobrescreviam o mesmo arquivo de estado (o mesmo convite era avisado duas vezes).
- **`cronInitialized: false` no status da migração é falso negativo** — `instrumentation.ts` e os route handlers recebem cópias separadas do módulo `src/lib/cron.ts`. O cron roda (confirmado no log de boot). Não "consertar" isso.

**Verificação:** `npx tsc --noEmit` limpo · `npm run build` OK · `npm run test:secretaria` → **65/65** · contra a agenda real: 8 cópias com convite pendente → **3 séries distintas** com as mensagens corretas, e a 2ª execução → **0 chegadas** (dedup) · resposta a todos os convites → as 3 séries liberadas (re-convite avisaria de novo) · a varredura de convites no bootstrap devolve as 3 séries mesmo com o registro de vistos cheio.

**Deploy:** commit `3fbf3b9` pushado. O **deploy em produção ficou pendente** — `source.autoDeploy: false` e o classificador bloqueou o `trigger_deploy` do EasyPanel. Produção continua no `257e97c` (confirmado pelo `commit.sha`), ou seja, **sem a correção**.

**Próximos passos:**
1. **Deploy do `3fbf3b9`** no EasyPanel (o push não dispara build).
2. Depois do deploy, `POST /api/cron/novos-eventos` com `{"soConvites":true}` — deve devolver as 3 séries pendentes e **enviar o aviso de verdade** (o `dryRun` no ambiente local não tem `TELEGRAM_BOT_TOKEN`).
3. Conferir o Telegram: chegam 3 avisos de convite (a Yasmim aparece como email, sem nome — o Google não manda `displayName` nesse caso).

**Fechamento (2026-11-04, tarde):** os três passos foram cumpridos.
1. O deploy saiu — produção está no `e18365f` (`commit.sha` do serviço `sintel/full_flow`), que já carrega o `3fbf3b9`.
2. A varredura de convites rodou em produção e avisou de verdade.
3. **Os 3 avisos chegaram ao Telegram** — `Aniversário Miguel` (03/11 19:00), `Consulta marcada: Obstetrícia Clínica` (05/11 09:00) e `Pagar conta de luz` (25/11 10:00), todos da `yasminloopesfraaga@gmail.com` e todos na agenda Felipe Oliveira. A Yasmim aparece **só como e-mail**, como previsto — o Google não manda `displayName` nesse caso.

O mesmo aviso de 08:00 trouxe a cobrança (1 pendência atrasada da Yasmim Duque) e o lembrete de proximidade (Largo da Carioca, 1h antes) — os três tipos de aviso saem no mesmo disparo, sem se misturarem.

---

### 2026-11-01 — Chegadas externas: aviso de evento externo e de convite

**O que foi feito:**

1. **Novo monitor de chegadas** — avisa no Telegram + Web Push quando um evento aparece na agenda sem ser criado pelo Flow: alguém cria direto no Google Calendar, ou alguém adiciona o Felipe como convidado. A mensagem diz **em qual agenda** o evento caiu (o pedido original).
   - `src/lib/novos-eventos.ts` — lógica pura, **sem nenhum import** (mesmo padrão de `secretaria-backend.ts`: o Node lê TS direto nos testes e não resolve caminho relativo sem extensão).
   - `src/lib/novos-eventos-monitor.ts` — varre, decide e envia; estado em `/app/data/.novos-eventos.json`.
   - `src/lib/push-notifier.ts` — `sendPushNotification()` extraído do `notifier.ts` e reusado pelos dois.
   - Cron a cada 5 min; disparo manual `POST /api/cron/novos-eventos` (`{"dryRun":true}` mostra as mensagens sem enviar).

**Bugs achados no caminho (todos achados testando contra a conta real, não por leitura):**

- **`organizer.self` não significa "o Felipe organizou"** — significa "o organizador é o dono **desta** agenda". Em agenda compartilhada, um evento de `ti@cfcontabilidade.com` vem com `self: true`. Usar isso como "evento próprio" esconderia justamente os eventos externos que o usuário quer saber.
- **Convite por `attendee.self` dá falso positivo** — em agenda compartilhada o participante com `self` é a conta da agenda (`ti@cfcontabilidade.com`), não o Felipe. Todo evento pendente da CF viraria "convite". A checagem é por e-mail.
- **`flowOpenSince` não prova que o evento é do Flow** — a migração noturna carimba ele em **todo** evento pendente, inclusive nos que vieram de fora, e mexe neles toda noite. Se ele contasse como marcador do Flow, a migração viraria uma fonte de falsos positivos. Só `flowOrigem` e os marcadores de interação (`flowPillar`, `flowImportant`, `flowDelegable`, `flowDelegateName`…) excluem o evento.
- **O bootstrap precisa da listagem completa**, não da janela de 24h: um evento antigo que a migração mexe vai reaparecer na varredura seguinte, e precisa já estar no registro.
- **`singleEvents: false` não suprime as instâncias recorrentes** quando combinado com `updatedMin` — o Google devolve cada ocorrência com id próprio. A identidade tem que ser o `iCalUID`.
- **O `patch` do Google faz MERGE** do `extendedProperties.private` (verificado): o marcador `flowOrigem` sobrevive à migração. O comentário em `patchAndMap` dizendo "substitui o inteiro" está errado.
- **`organizer.displayName` nem sempre vem preenchido** — o nome do autor sai do participante marcado com `organizer: true`.

**Decisões:**

- **Identidade = `iCalUID`**, não o id: as ocorrências de uma série têm ids diferentes a cada semana. Sem isso, entrava um aviso novo toda semana para a mesma série.
- **Registro por `iCalUID` + lista de agendas onde apareceu** — é o que distingue "chegou" de "mudou de agenda" (mesmo evento, outro lugar).
- **Varredura incremental** (desde a última varredura, 2 min de folga) com piso de 24h — não baixa 24h de eventos a cada 5 min.
- **Convite novo de um evento já conhecido na agenda compartilhada avisa**; evento que só mudou de agenda, não. O primeiro é informação nova; o segundo não.
- **E-mail do usuário vem do `AUTH_USER_EMAIL`; se estiver vazio, do id da agenda `primary`** (que é o e-mail da conta no Google). No ambiente local o `AUTH_USER_EMAIL` está vazio.

**Arquivos novos:** `src/lib/novos-eventos.ts` · `src/lib/novos-eventos-monitor.ts` · `src/lib/push-notifier.ts` · `src/app/api/cron/novos-eventos/route.ts` · `tests/novos-eventos.test.mjs`
**Arquivos modificados:** `src/lib/google-calendar.ts` (`flowOrigem` no `createEvent`, `listarEventosModificados`, `listarTodosEventos`, `listarEmailDoUsuario`) · `src/lib/notifier.ts` (push extraído) · `src/lib/cron.ts` (job de 5 min) · `.env.example` · `.gitignore` · `package.json` (`--experimental-strip-types` no `test:secretaria`) · `CLAUDE.md`

**Verificação:** `npx tsc --noEmit` limpo, `npm run build` OK, `npm run test:secretaria` → 56/56 (25 novos). Contra a conta real: o bootstrap registrou 3074 eventos sem avisar ninguém; a varredura seguinte deu **0 chegadas** (nenhum falso positivo, mesmo com a migração tendo mexido em eventos); removendo o convite real do registro, a varredura o detectou ("Aniversário Miguel", da Yasmim, agenda Felipe Oliveira) e **não** repetiu no ciclo seguinte. O evento "Largo da Carioca" (marcado pelo Flow) não gera aviso.

**Decisões pendentes do Felipe:** `NOVOS_EVENTOS_AVISAR_PROPRIOS=on` avisa também sobre eventos criados por ele fora do Flow (padrão: só o que veio de fora). E as agendas ignoradas por padrão são só as de feriado.

**Próximos passos:** redeploy no EasyPanel e conferir o aviso real no Telegram (o ambiente local não tem `TELEGRAM_BOT_TOKEN` nem subscriptions de push).

---

### 2026-10-30 (b) — Tag D gravada no evento do Chrome

**O que foi feito:**

1. **Redeploy confirmado**: produção está com `FLOW_API_WRITE_TOKEN` configurado — um PATCH com token inválido devolve **401 "Token sem permissão de escrita"**. Se o servidor não tivesse a variável, a resposta seria 503 "escrita desabilitada".
2. **Evento `5mq9q3n9cvf09u4r9bragv0jao` (Atualizar Google Chrome nos Macs — agenda TI CF Contabilidade) marcado com `delegavel: true`.** Confirmado por releitura (app local e produção): `delegavel: true`, `categoria` limpa (era "operational"), `responsavel` (André Palmeiro), `pilar` (trabalho), `importante` e `status` (concluido) intactos.
   - A gravação saiu pelo **app local** (`npm run dev` com um `FLOW_API_WRITE_TOKEN` local): o valor do token de escrita não está em nenhum arquivo legível na máquina — só no EasyPanel. Mesmo Google, mesma conta, mesmo efeito.
3. **`mcp/aplica-delegavel.mjs` segue como o caminho oficial** (MCP → API de escrita, prévia e depois `confirmar: true`); ele exige `FLOW_API_WRITE_TOKEN` no ambiente.

**O que ficou pendente:**

- **A produção continua no commit `b370060`** (29/10) — o `commit.sha` do serviço `sintel/full_flow` no EasyPanel aponta para ele, e o `tools/list` do `/mcp` de produção devolve `criar_evento`/`atualizar_evento` **sem** `delegavel`/`importante` (o app local, com o mesmo código, devolve com). Ou seja: o redeploy não pegou o `25e45c0`, e o Claude no celular **não consegue pedir a tag D** porque o schema publicado é o antigo. O `FLOW_API_WRITE_TOKEN` está no env do serviço (44 chars) — esse lado está certo.
- **Os 8 tools que o conector do claude.ai mostra não provam acesso de escrita**: as ferramentas de escrita são registradas de todo jeito e só respondem "este conector só lê" quando o token apresentado é o de leitura (`podeEscrever` em `src/app/mcp/route.ts`). O que decide é o **header** do conector: tem que ser `Authorization: Bearer <FLOW_API_WRITE_TOKEN>` (a rota também aceita `x-api-key` e `x-flow-token`).
- **`~/.claude.json` (conector `flow-secretaria` do Claude Code) ainda só tem o token de leitura** — o `env` tem `FLOW_API_URL` e `FLOW_API_TOKEN`, sem `FLOW_API_WRITE_TOKEN`. Sem ele, `criar_evento`/`atualizar_evento` respondem "este conector só lê" no Claude Code e no Claude Desktop.
- **O servidor MCP desta sessão subiu antes do commit `25e45c0`**: o schema que ele expõe ainda não tem `delegavel`/`importante`. Reiniciar o Claude Code resolve os dois pontos de uma vez.
- **A tag D não aparece em evento concluído**: `categoryLetters` (`src/lib/aging.ts`) devolve lista vazia quando `isComplete`, e a aba "Tarefas para delegar" da Revisão Semanal filtra `isDelegable && !isComplete && !isCancelled`. O dado fica gravado; a exibição é que não mostra.

**Como conferir se o conector tem permissão de escrita (sem gravar nada):** `POST /mcp` com `tools/call` em `atualizar_evento` e o token de leitura devolve o texto "este conector só lê"; com o token de escrita, devolve a prévia. Do lado do EasyPanel, `services.app.inspectService` responde com `commit.sha` — é o commit que está no ar, e o `source.autoDeploy` (`false`) confirma que push não é deploy.

---

### 2026-10-30 — Marcações delegável/importante na escrita da secretária

**O que foi feito:**

1. **Diagnóstico**: o Claude no celular criou uma tarefa com responsável, categoria e pilar — e o evento voltou com `delegavel: false` e `importante: false`. A causa não era o Flow calculando nada: **`delegavel` e `importante` não existiam no caminho de escrita**. O `inputSchema` da `criar_evento` não tinha os campos, e o `criarEvento` só repassava `pilar`, `categoria` e `responsavel` — o `createEvent` do Google aceita `isDelegable`, mas nada na rota da secretária o preenchia. Sem parâmetro, "false" é a única saída possível, e o modelo respondeu como se fosse valor computado.
2. **`delegavel` e `importante` abertos para escrita** — MCP (`criar_evento`/`atualizar_evento`) e API REST (que usa o mesmo contrato). No `criarEvento` viram `isDelegable`/`isImportant` do `createEvent`; no `atualizarEvento` são operações próprias (`markEventDelegable`/`markEventUndelegable`/`markEventImportant`/`markEventUnimportant`), no mesmo padrão de `pilar`/`categoria`/`responsavel`.
3. **D/O/E são um slot só**, espelhando o controle segmentado do popover (decidido com o Felipe): `categoria` (O/E) e `delegavel` (D) são **mutuamente exclusivos**. Escolher a categoria desliga o D; marcar o D limpa a categoria. Pedir os dois na mesma chamada é **400 com mensagem explicativa**, não sobrescrita silenciosa.
4. **O `inputSchema` das ferramentas explica a diferença**: `responsavel` é quem fica com a entrega; `delegavel` é a tag de "candidata a delegação permanente", que alimenta a aba "Tarefas para delegar" da Revisão Semanal. As duas marcações novas também entram na prévia (o bloco sem `confirmar`).
5. **Validação que não engole erro**: valor não-booleano em `delegavel`/`importante` → 400. Categoria fora do enum → 400 (antes era apagada em silêncio — e, com a regra de exclusividade, teria derrubado o D junto).

**Arquivos modificados:** `src/lib/secretaria-backend.ts` (contrato) · `src/lib/secretaria-service.ts` (validação + gravação dos marcadores) · `src/lib/secretaria-mcp.ts` (schema, descrição e prévia) · `tests/secretaria.test.mjs` (5 casos novos) · `CLAUDE.md`

**Bug do servidor stdio (achado depois):** `mcp/server.ts` chamava `criarServidorSecretaria()` sem opções, e `podeEscrever` tem default `false` — ou seja, **o Claude Code/Desktop nunca conseguiu escrever**, com ou sem `FLOW_API_WRITE_TOKEN`. Toda escrita respondia "Este conector está com o token de LEITURA". Agora `mcp/server.ts` deriva `podeEscrever` da presença de `FLOW_API_WRITE_TOKEN`, como o README já prometia.

**Verificação:** `npx tsc --noEmit` limpo (app e mcp), `npm run build` OK, `npm run test:secretaria` → 31/31. A verificação viva contra a agenda real (criar evento de teste com as tags, conferir no popover e apagar) ficou pendente — o classificador de comandos bloqueou a escrita via curl na agenda compartilhada.

**Verificação do caminho de escrita (local, sem tocar na agenda):** contra o app local com `FLOW_API_WRITE_TOKEN`, `PATCH /api/secretaria/eventos/{id}` com id inexistente devolve — `categoria` + `delegavel: true` → **400** "mutuamente exclusivos"; `delegavel: "sim"` → **400** "deve ser booleano"; token de leitura → **401** "Token sem permissão de escrita"; `delegavel: true` válido → **404 "Evento não encontrado"**, ou seja, passou pela validação e chegou ao Google. Pelo MCP (stdio, apontado para o app local) o `listTools` expõe `delegavel` e `importante` em `criar_evento` e `atualizar_evento`, e a prévia da `atualizar_evento` mostra "• delegavel: true".

**Deploy:** o push para `main` **não** dispara build — o serviço `sintel/full_flow` está com `source.autoDeploy: false`. O deploy precisa ser acionado no EasyPanel.

**API do EasyPanel mudou** (isso quebrou todas as ferramentas do MCP `easypanel-mcp-multi`, que devolviam 404): a base deixou de ser `/api/trpc` e passou a ser `/api/rpc`; o procedimento vai no caminho com **"/"** (`projects/listProjects`), e não com ponto — o `rpc.method` com ponto é só etiqueta de telemetria; o corpo é `{ json: <input> }` e a resposta vem como `{ json: <dado> }`. Os procedimentos também mudaram de nome: `projects.list` → `projects.listProjects`, `projects.get` → `projects.inspectProject`, `services.get` → `services.app.inspectService` (o serviço é qualificado pelo tipo: app, compose, box, mysql…), `deployments.create` → `services.app.deployService`, `monitor.getServiceLogs` → `logs.queryServiceLogs`.

**Decisões:**
- **Espelhar a UI na API** (decidido com o Felipe): D/O/E exclusivos, em vez de deixar a IA marcar "operacional + delegável" ao mesmo tempo — que o popover não representa e que o próximo salvamento pela interface apagaria.
- **Erro explícito em vez de precedência silenciosa**: quando a IA erra a combinação, ela recebe o 400 e escolhe de novo, em vez de o app adivinhar o que ela quis dizer.

**Próximos passos (atualizado em 2026-10-30 (b)):**
1. **Redeploy** do serviço `sintel/full_flow` — **refeito**: o primeiro não pegou o `25e45c0` (produção ficou no `b370060`, confirmado pelo `commit.sha` e pelo schema do `/mcp`). O `FLOW_API_WRITE_TOKEN` já está no env do serviço.
2. **Dar `FLOW_API_WRITE_TOKEN` ao conector do Claude Code** — ainda falta: o `~/.claude.json` só tem o token de leitura, e é por isso que `atualizar_evento` responde "este conector só lê". Reiniciar o Claude Code depois de mexer nisso (o servidor MCP sobe com o schema antigo).
3. ~~**Marcar o evento do Chrome** (`5mq9q3n9cvf09u4r9bragv0jao`) com `delegavel: true`~~ — **feito**: a categoria "operacional" foi limpa pela exclusividade, como previsto.

O script `mcp/aplica-delegavel.mjs` faz o passo 3 pelo mesmo caminho que o Claude no celular usa (servidor MCP → API de escrita): primeiro mostra a prévia, depois grava com `confirmar: true`. Ele só funciona depois do redeploy (é o servidor de produção que precisa conhecer o campo `delegavel`) e com o token de escrita no ambiente.

---

### 2026-10-29 (c) — Fase 4: escrita no Flow pelo Claude (MCP)

**O que foi feito:**

1. **Duas ferramentas de escrita** no MCP: `criar_evento` e `atualizar_evento` (com `acao: "concluir"`). O Claude no celular agora cria e edita eventos direto no Flow, em vez de usar o Google Calendar dele — o que perderia migração, pilares, lembrete e cobrança.
2. **Token de escrita separado** (`FLOW_API_WRITE_TOKEN`). O token de leitura continua só leitura: com ele, as ferramentas de escrita respondem "este conector não tem permissão de escrita". O token de escrita também lê (é superconjunto). No conector do claude.ai, é o token de escrita que dá poder de criar.
3. **Confirmação obrigatória**: toda escrita exige `confirmar: true`. Sem o campo, a ferramenta devolve **só a prévia** do que vai acontecer — a descrição da ferramenta manda o Claude mostrar a prévia e só repetir a chamada depois que o usuário autorizar. É o que segura a escrita no celular, onde o conector roda em "sempre permitir".
4. **Endpoints HTTP de escrita**: `POST /api/secretaria/eventos` e `PATCH /api/secretaria/eventos/{id}`, com `exigirEscrita` na guarda. O `checkToken` passou a aceitar token de leitura **ou** de escrita; a exigência de escrita é opt-in por rota.
5. **Payload tolerante**: as funções de escrita aceitam camelCase **e** snake_case (as ferramentas MCP falam snake_case, a API HTTP camelCase). Sem normalizar, um campo em snake_case era ignorado em silêncio — o pior tipo de bug numa escrita.
6. **`createEvent` passou a criar evento de dia inteiro** quando o início é só data (`YYYY-MM-DD`), com fim exclusivo (dia seguinte), como o Google espera.

**Bugs achados no caminho:**
- `acao: "concluir"` encerrava o fluxo e descartava os outros campos da mesma chamada (o título não era alterado). Concluir passou a ser a última etapa.
- A API REST passou a aceitar token sem o prefixo `Bearer` (quebrava o contrato documentado) — a tolerância ficou só na rota `/mcp`, que é onde o conector do claude.ai limita os cabeçalhos.

**Arquivos novos:** (nenhum — a Fase 4 cabia nos arquivos da Fase 1/2)
**Arquivos modificados:** `src/lib/secretaria-service.ts` (escrita) · `src/lib/secretaria-backend.ts` (contrato) · `src/lib/secretaria-mcp.ts` (ferramentas) · `src/lib/secretaria-auth.ts` (token de escrita) · `src/lib/secretaria-route.ts` · `src/lib/google-calendar.ts` (dia inteiro) · `src/app/mcp/route.ts` · `src/app/api/secretaria/eventos/route.ts` · `src/app/api/secretaria/eventos/[id]/route.ts` · `tests/secretaria.test.mjs` · `.env.example` · `mcp/README.md`

**Verificação:** `npx tsc --noEmit` limpo, `npm run build` OK, `npm run test:secretaria` → 26/26 (5 novos: portão de escrita e validação — sem gravar nada na agenda real). À mão, contra a agenda real: criação com hora, criação de dia inteiro, mover (data + hora), alterar título + concluir em uma chamada; token de leitura barrado na escrita; prévia **sem** `confirmar` não gravou nada. Eventos de teste apagados no fim.

**Decisões:**
- **Fase 4 liberada com o Felipe** ("Implementar Fase 4 agora") — antes estava adiada por decisão do plano
- **Confirmação no schema (`confirmar: true`)**, e não um diálogo do app: é o que funciona num conector remoto que não tem UI de aprovação
- **Sem ferramenta de apagar**: excluir evento por IA é o tipo de operação que não volta — fica fora

**Próximos passos:** no EasyPanel, gerar `FLOW_API_WRITE_TOKEN` e trocar o header do conector do claude.ai para esse token; aí o Claude cria eventos no Flow.

---

### 2026-10-29 (b) — Conector do claude.ai: "fetch failed" no /mcp

**O que foi feito:**

1. **Compatibilidade do protocolo MCP na rota `/mcp`** — o SDK oficial exige que o POST traga `Accept` com `application/json` **E** `text/event-stream`; cliente que manda só um dos dois levava 406, e o conector da Anthropic reportava isso como o genérico "fetch failed". A rota agora normaliza o `Accept`, responde no formato que o cliente pediu (JSON ou SSE), delega GET/DELETE ao transporte (o protocolo permite stream SSE via GET) e derruba o keep-alive do stream de 15s pra 1s (os headers saem na hora).
2. **Fim do hop interno de rede** — a lógica de consulta da secretária saiu das rotas e foi pra `src/lib/secretaria-service.ts`. O MCP do app agora usa um backend **direto** (mesmo processo, sem HTTP): dentro do container, `localhost:3000` não era alcançável (o erro real era 504/fetch failed do MCP pra API). O servidor stdio continua pelo backend HTTP, porque ele roda fora do app.
3. **Contrato do backend** em `src/lib/secretaria-backend.ts` (só tipos, sem import — o MCP roda TypeScript direto pelo Node e não resolve o alias `@/`).
4. **Timeout de 30s** nas chamadas do MCP pra API, com mensagem clara; **log `[MCP]`** em toda requisição (method, status, duração, accept, protocolo, sessão, IP, UA).

**Arquivos novos:** `src/lib/secretaria-service.ts` · `src/lib/secretaria-backend.ts`
**Arquivos modificados:** `src/app/mcp/route.ts` · `src/lib/secretaria-mcp.ts` · as 6 rotas de `src/app/api/secretaria/**` · `mcp/README.md`
**Decisões:**
- **Backend direto no app, HTTP no stdio** — o token do Google já está no processo do app; o hop só trazia risco de porta/DNS/proxy
- **Uma implementação da regra de negócio** (serviço) consumida pelas rotas HTTP e pelo MCP — resposta idêntica nos dois caminhos, sem cópia

**Verificação:** `npx tsc --noEmit` limpo (app e mcp), `npm run build` OK, `npm run test:secretaria` → 21/21, `mcp/smoke-test.mjs` (stdio, backend HTTP) OK, e as 6 ferramentas do `/mcp` (backend direto) devolvendo a agenda real.

**Próximos passos:** redeploy no EasyPanel e reteste no conector do claude.ai (celular).

---

### 2026-10-29 — Secretária de IA: MCP (fase 2) + monitoramento (fase 3)

**O que foi feito:**

1. **Servidor MCP** em `mcp/` — TypeScript no stdio, 6 ferramentas de leitura, chamando a API REST do Flow. `mcp/README.md` traz o registro no Claude Code e no Claude Desktop. Dependências isoladas no `mcp/package.json` (SDK oficial + zod 4).
2. **Monitoramento dentro do Flow** (sem n8n, como decidido): lembretes de proximidade (1 dia/1h/10min), cobrança escalonada das delegações atrasadas (3/7/14 dias), resumo da manhã e fechamento do dia — tudo no Telegram.
3. **Disparo manual** `POST /api/cron/secretaria` — com `dryRun` devolve o texto sem enviar, pra testar na hora.
4. **O digest antigo (`delegation-digest.ts`) foi removido** — a cobrança nova faz o mesmo trabalho, com escalonamento.

**Bugs achados e corrigidos no caminho:**
- **A busca da agenda duplicava** entre notifier e secretária → o Google estourou o rate limit. Agora o cron busca uma vez e entrega a mesma lista pros dois.
- **"Atrasada" era medida pela data do evento** — sem sentido aqui, porque a migração noturna empurra tudo pra hoje. Agora usa `dias_em_aberto` (openSince).
- **Conflitos de horário inúteis** (listavam todos os pares) → agrupados por union-find, e eventos com mais de 4h (tempo aberto/marcador) não bloqueiam horário.
- **Janela de ±1,2 min no degrau de 10 min** era apertada demais pro cron → ±2 min.
- **`secretariaAtiva()` exigia `TELEGRAM_CHAT_ID`** → em ambiente sem Telegram, o monitor inteiro nem rodava (e o disparo manual não funcionava).

**Verificação:** `npx tsc --noEmit` limpo (app e mcp), `npm run build` OK, `npm run test:secretaria` → 21/21. Testado ao vivo contra a agenda real: os quatro tipos de mensagem foram montados e conferidos (resumo, cobrança, fechamento e proximidade — o de proximidade disparou de verdade num evento de teste, e o dedup segurou o segundo disparo). Os 6 eventos de teste foram apagados.

**Decisões:**
- **Fase 3 dentro do Flow, não n8n** (decidido com o Felipe) — o app já tem cron, Telegram e Web Push; n8n seria mais uma peça.
- **Canal: só Telegram** (decidido).
- **MCP em TypeScript no repo** (decidido) — uma pasta à parte, com `package.json` e `tsconfig.json` próprios; o `tsconfig.json` do app exclui `mcp/` (imports com extensão `.ts`).
- **Janela por agenda** implementada conforme o plano (CF só em horário comercial, Pessoal fora do expediente, SI/DevPoint/YFLume o dia todo).

**Arquivos novos:** `mcp/` (server.ts, flow-api.ts, smoke-test.mjs, README.md, package.json, tsconfig.json) · `src/lib/secretaria-monitor.ts` · `src/lib/secretaria-regras.ts` · `src/app/api/cron/secretaria/route.ts`
**Arquivos alterados:** `src/lib/cron.ts` · `src/lib/notifier.ts` · `tsconfig.json` · `.env.example` · `.gitignore` · `CLAUDE.md`
**Removidos:** `src/lib/delegation-digest.ts`

**Próximos passos:** Fase 4 (ações de escrita com confirmação) — só depois de alguns dias de uso do monitoramento.

---

### 2026-10-28 (b) — API da secretária (Fase 1)

**O que foi feito:**

1. **API REST de leitura** em `/api/secretaria/*` — base pra secretária de IA (Claude/MCP). Seis endpoints: `agendas`, `eventos`, `eventos/proximos`, `eventos/em-aberto`, `eventos/por-responsavel`, `eventos/{id}`.
2. **Auth por bearer token** (`FLOW_API_TOKEN` no env), com comparação timing-safe, rate limit de 120 req/min por IP e log de acesso. `api/secretaria` foi pra allowlist do middleware — a sessão NextAuth não vale pra ela.
3. **Dois campos que o plano pedia e o app não tinha**: `status` (derivado: aberto/concluído/cancelado/recusado) e `atualizado_em` (mapeado do `updated` do Google — novo `updatedAt` no `FlowTask`).
4. **Normalização de texto compartilhada** — `normalizeText` saiu do `google-calendar.ts` pra `src/lib/text.ts` (o `normalizeForSearch` virou wrapper, sem quebrar quem usava).
5. **Testes** — `npm run test:secretaria`: 19 testes de integração HTTP (sobe o dev server com token de teste). Sem dependência nova: runner nativo do Node (`node --test`), arquivo em JS puro.

**Decisões tomadas:**
- **Monitoramento vai DENTRO do Flow, não no n8n** (decidido com o Felipe) — o app já tem cron a cada minuto, Telegram e Web Push; n8n seria mais uma peça sem ganho
- **Canal de aviso: Telegram** (decidido) — já integrado, sem cadastro nem custo
- **MCP em TypeScript no próprio repo** (decidido) — mesma stack, tipagem compartilhada com a API
- **Lógica pura isolada em `src/lib/secretaria.ts`** — status/filtros/paginação testáveis sem HTTP
- **Janela máxima de 366 dias por consulta** — sem isso, uma query de 100 anos no Google demorava 30s
- **`getEventFromAnyCalendar` paraleliza** as buscas entre agendas — em série, o detalhe de um evento levava dezenas de segundos
- **Agendas da secretária são as "reader"**, não só as graváveis — a API é de leitura e precisa enxergar as compartilhadas só-leitura

**Divergência com o plano:** o plano cita as agendas CF, Pessoal, Infotec e DevPoint — as reais são **TI CF Contabilidade, Soluções Inteligentes, Felipe Oliveira, DevPoint e YFLume** (não existe Infotec).

**Arquivos modificados/novos:**
- `src/lib/secretaria.ts` (novo) — lógica pura da API
- `src/lib/secretaria-auth.ts` (novo) — bearer token, rate limit, log
- `src/lib/secretaria-route.ts` (novo) — envelope comum das rotas (guarda, token do Google, erro, log)
- `src/lib/text.ts` (novo) — normalização de texto
- `src/app/api/secretaria/**` (novo) — 6 rotas
- `src/lib/google-calendar.ts` — `mapEvent` mapeia `updated`; `listReadableCalendars` e `getEventFromAnyCalendar` novos; `normalizeForSearch` delegando pro `text.ts`
- `src/types/task.ts` — `updatedAt`
- `src/middleware.ts` — `api/secretaria` na allowlist
- `src/lib/delegation.ts` — `normalizeDelegateName` movido pra cá (o `delegate-contacts.ts` importava, mas ele usa `fs` e não pode entrar no bundle do cliente)
- `tests/secretaria.test.mjs` (novo) + `package.json` (script `test:secretaria`)
- `.env.example` — `FLOW_API_TOKEN`

**Verificação:** `npx tsc --noEmit` limpo, `npm run build` OK (6 rotas registradas), `npm run test:secretaria` → 19/19 passando.

**Próximos passos:** Fase 2 (servidor MCP em TypeScript) e Fase 3 (monitoramento no Flow com Telegram), aguardando o OK.

---

### 2026-10-28

**O que foi feito:**

1. **Responsável pela entrega (`delegateTo`)** — Novo campo na tarefa: quem você delegou. Persistido em `extendedProperties.private` (`flowDelegateEmail` + `flowDelegateName`), sem banco de dados. Marcável na edição do evento (bloco "Delegar para" no `EventPopover`) e na criação (`TaskForm`). A lista de responsáveis vem dos **convidados do próprio evento** (clicar num convidado define o responsável) ou digitando o e-mail, com as sugestões de `/api/attendees/frequent`. Aparece no modo leitura do popover e como ícone 👤 ciano nos cards do calendário.
2. **Painel de Cobrança** — Nova visão no header (ícone de alerta, badge vermelho com o nº de atrasadas). Agrupa as delegações por pessoa, com atrasadas no topo (`venceu 12/10`, `venceu há 3 dias`), vence hoje em âmbar e as em dia em branco. Botão ✓ pra concluir direto do painel. Abas "Atrasadas" / "Todas".
3. **Endpoint `/api/tasks/delegated`** — Devolve os eventos com responsável numa janela de 180 dias atrás a 60 dias à frente (já concluídos/cancelados fora). O `CalendarView` carrega em background pra alimentar o badge do header.
4. **Resumo diário no Telegram (opcional, ativo)** — Job às 08:00 no `cron.ts` manda as delegações atrasadas agrupadas por pessoa. Estado de dedup em `/app/data/.delegation-digest-state.json` (um envio por dia).

**Arquivos modificados:**
- `src/types/task.ts` — `TaskDelegate` + `delegateTo` em `FlowTask`/`CreateTaskInput`/`UpdateTaskInput`
- `src/lib/google-calendar.ts` — `mapEvent` lê a delegação; `createEvent` grava; nova `setEventDelegate`; helper `patchPrivateProps` (GET + reenvia o `private` map inteiro) aplicado nos marcadores de importante/delegável/categoria/pilar e na gravação do lembrete
- `src/lib/delegation.ts` — novo: prazo do evento, status (atrasado/hoje/futuro) e agrupamento por responsável
- `src/lib/delegation-digest.ts` — novo: resumo diário pro Telegram
- `src/app/api/tasks/delegated/route.ts` — novo
- `src/app/api/tasks/[eventId]/route.ts` — branch `delegateTo` no PATCH
- `src/components/dashboard/CobrancaView.tsx` — novo
- `src/components/calendar/EventPopover.tsx` — leitura + edição da delegação
- `src/components/tasks/TaskForm.tsx` — delegação na criação
- `src/components/calendar/CalendarView.tsx` — modo de visualização unificado (`mode`), badge + painel de cobrança, PATCH separado da delegação
- `src/components/tasks/TaskBlock.tsx`, `TaskItem.tsx` — ícone 👤
- `src/lib/cron.ts` — job diário das 08:00

**Decisões tomadas:**
- `isDelegable` ("isto é delegável") e `delegateTo` ("isto foi delegado para X") são independentes — um não implica o outro
- A delegação é uma operação de PATCH dedicada (igual `isImportant`/`pillar`), não entra no payload geral do `updateEvent` — o `PATCH` da API tem branches exclusivos e o campo novo seria ignorado no caminho genérico
- Prazo = dia do início do evento; evento de dia inteiro usa o prefixo literal da data, com hora usa o timezone do app (regra de `getTaskGridDateKey`)
- `extendedProperties.private` no `patch` do Google faz **merge** (omitir = manter, `null` = remover) — confirmado na doc oficial. O helper `patchPrivateProps` reenvia o mapa inteiro pra não depender do comportamento de merge
- Recorrentes: a delegação vale só para a ocorrência editada (scope `this`), como as outras marcações
- Badge no header em vez de só o painel: o painel exige abrir o app, o badge te puxa pra cobrar

**Verificação:** `npx tsc --noEmit` limpo e `npm run build` OK. Testado ao vivo contra o Google Calendar real (dev local com token válido): criação com `delegateTo` grava e devolve, `/api/tasks/delegated` lista, PATCH troca o responsável, marcar como importante não apaga a delegação, `delegateTo: null` remove (preservando o "importante"), evento de teste apagado no final.

**Ajustes na mesma sessão (feedback do Felipe):**
- **Painel de cobrança recarrega sozinho** ao abrir a aba (`useEffect` no `mode === "cobranca"`), não só no boot.
- **Ícone da cobrança trocado** — era o triângulo de alerta, já usado pra evento em atraso/conflito. Agora é o ícone de pessoas (`user-group`), sem colisão com o triângulo nem com o clipboard da Revisão Semanal.
- **Responsável passa a ser identificado pelo NOME**, não pelo e-mail. `TaskDelegate` continua com `name` + `email`, mas o nome é a chave: o e-mail vira informação extra (só existe quando o responsável é um convidado do evento). `delegateTo` sem e-mail é válido.
- **Nomes já usados ficam registrados** em `/app/data/.delegate-contacts.json` (contagem + última vez), alimentados por `rememberDelegateName()` no `setEventDelegate`/`createEvent`. O seletor "Delegar para" sugere esses nomes + os convidados do evento (pelo nome), e o campo fica livre pra digitação quando a pessoa não estiver na lista.
- **Agrupamento do painel por nome normalizado** (sem acento, minúsculo) — "Maria" e "maria silva" caem no mesmo grupo.

**Arquivos modificados (ajustes):** `src/types/task.ts`, `src/lib/delegation.ts`, `src/lib/delegate-contacts.ts` (novo), `src/lib/google-calendar.ts`, `src/lib/delegation-digest.ts`, `src/app/api/delegates/route.ts` (novo), `src/app/api/tasks/delegated/route.ts`, `src/components/calendar/CalendarView.tsx`, `src/components/calendar/EventPopover.tsx`, `src/components/tasks/TaskForm.tsx`, `.gitignore`

**Verificação (ajustes):** `npx tsc --noEmit` limpo e `npm run build` OK. Ao vivo: evento criado com `delegateTo` só com nome (sem e-mail) é gravado e listado; `/api/delegates` registra "Maria Silva"; trocar a caixa do nome ("maria silva") mantém a mesma pessoa no contador; evento de teste apagado no fim.

**Próximos passos:** conferir visualmente o painel de cobrança e o bloco "Delegar para" no `npm run dev`; redeploy no EasyPanel.

---

### 2026-10-26

**O que foi feito:**

1. **Calendário começa no domingo** — As views semanal e mensal passaram a ordenar as colunas de domingo a sábado (antes começavam na segunda). A grade do mês agora mostra os cabeçalhos `Dom Seg Ter Qua Qui Sex Sáb`, com os dias de overflow do mês anterior/Seguinte esmaecidos nas pontas.
2. **Fim de semana da semana em uma constante** — Criado `WEEK_STARTS_ON = 0` em `src/lib/timezone.ts` (módulo que já é dono da semântica de data/dia-da-semana do projeto, com a convenção `0 = domingo`). A constante é usada em `MonthView`, `WeekView` e `CalendarView`, evitando `0` mágico espalhado — voltar pra segunda no futuro é uma edição de uma linha só.
3. **Janela de fetch e cabeçalho sincronizados** — `CalendarView` passou a calcular a faixa de busca do mês/semana com o mesmo `weekStartsOn` da grade. Sem isso, mudar só as colunas visuais cortaria ou duplicaria eventos nas bordas da semana.
4. **Consistência no dashboard e nas estatísticas** — O heatmap anual do dashboard (colunas D S T Q Q S S) e os "Pilares da semana atual" do endpoint `/api/stats` passaram a usar domingo como início da semana.
5. **Verificação** — `npx tsc --noEmit` limpo e `npm run build` OK. Validação visual não foi feita (decidido pular): não há biblioteca de automação de browser no projeto e o `npm run dev` foi encerrado ao fim da sessão.

**Arquivos modificados:**
- `src/lib/timezone.ts` — nova constante exportada `WEEK_STARTS_ON`
- `src/components/calendar/MonthView.tsx` — `DAY_NAMES` reordenado (Dom→Sáb) + `startOfWeek`/`endOfWeek` com `WEEK_STARTS_ON`
- `src/components/calendar/WeekView.tsx` — `weekStart`/`weekDays` com `WEEK_STARTS_ON`
- `src/components/calendar/CalendarView.tsx` — faixa de fetch e rótulo do header da semana/mês com `WEEK_STARTS_ON`
- `src/app/api/stats/route.ts` — "Pilares da semana atual" agora começa no domingo
- `src/components/dashboard/DashboardView.tsx` — heatmap anual em colunas Dom→Sáb

**Decisões tomadas:**
- Constante centralizada em `src/lib/timezone.ts` em vez de exportar de `calendarLayout.ts` — segue o mesmo raciocínio de `isBusinessHoursCalendar` (vindo de `pillar-config.ts`), que já virou export único compartilhado
- Escopo além das duas views pedidas (dashboard + `/api/stats`) — a ordem de semana ficaria incoerente entre telas se só a grade mudasse
- Nenhuma biblioteca nova instalada (regra do projeto); validação visual deixada para o usuário

**Próximos passos:** conferir visualmente as views semanal e mensal no `npm run dev`; redeploy no EasyPanel.

---

### 2026-10-13

**O que foi feito:**

1. **Bot Telegram com caminho de ENTRADA** — Webhook em `/api/telegram/webhook` (POST) que recebe updates do Telegram, valida `X-Telegram-Bot-Api-Secret-Token` + `TELEGRAM_USER_ID`, e despacha `message`/`callback_query`. O bot pode ler agenda (`/hoje`, `/amanha`, `/semana`, `/buscar`), criar eventos (`/criar` literal ou frase livre via Claude), confirmar criação com botões inline (`[✅ Criar] [✏ Editar] [❌ Cancelar]`), concluir (`/concluir` ou "já fiz X") e apagar (`/cancelar` ou "apaga X"). `/undo` desfaz o último batch (TTL 60s, em memória).
2. **NLP via Claude (`parseChatIntent`)** — Wrapper separado do `extractEventFieldsFromMedia` com prompt otimizado pra frases curtas de chat. Modelo `claude-opus-5` com `output_config.effort: "low"`, schema JSON estruturado retornando `kind ∈ {create, query, complete, delete, unknown}`. Manda `sendChatAction("typing")` antes pra dar feedback enquanto processa.
3. **Auto-setWebhook idempotente no `instrumentation.ts`** — `ensureTelegramWebhook` só chama `setWebhook` se `getWebhookInfo.url` divergir da `TELEGRAM_WEBHOOK_URL`. `ensureMyCommands` registra o menu de comandos (uma vez).
4. **`src/lib/telegram.ts` estendido** — `sendTelegramMessage` aceita `reply_markup` (InlineKeyboardMarkup), adicionados `editTelegramMessage`, `answerTelegramCallbackQuery`, `sendTelegramChatAction`, `ensureTelegramWebhook`, `ensureMyCommands`. API única via `callTelegram(method, body)`, sem dependência nova.
5. **Segurança** — `TELEGRAM_USER_ID` obrigatório (se ausente, bot rejeita TUDO). Dedup de `update_id` em `Set` com cap 1000 (replay defense). Resposta 200 imediata, processamento em background.
6. **Allowlist no middleware** — `api/telegram` adicionado ao matcher para o webhook não ser barrado pelo NextAuth.

**Arquivos modificados:**
- `src/lib/telegram.ts` — reescrito: `callTelegram`, `sendTelegramMessage` (com `replyMarkup`), `editTelegramMessage`, `answerTelegramCallbackQuery`, `sendTelegramChatAction`, `ensureTelegramWebhook`, `ensureMyCommands`
- `src/middleware.ts` — `api/telegram` na allowlist
- `src/instrumentation.ts` — `ensureTelegramWebhook` + `ensureMyCommands` no boot
- `.env.example` — documentadas `TELEGRAM_USER_ID`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_WEBHOOK_URL`
- **Criados** (bot):
  - `src/app/api/telegram/webhook/route.ts` — POST handler com validação de secret
  - `src/lib/telegram-bot/types.ts` — `TgUpdate`, `TgMessage`, `TgCallbackQuery`, `ChatIntent`, `UndoBatch`, `PendingCreate`
  - `src/lib/telegram-bot/security.ts` — `isAuthorizedUpdate` (user_id + dedup)
  - `src/lib/telegram-bot/formatter.ts` — `escapeHtml`, `formatDateBr`, `formatTimeRange`, `formatTaskLine`, `formatTaskList`
  - `src/lib/telegram-bot/undo.ts` — `undoStore` + `pendingCreates` em memória com cleanup
  - `src/lib/telegram-bot/intent.ts` — `parseChatIntent` (Claude com prompt próprio)
  - `src/lib/telegram-bot/commands.ts` — handlers de `/hoje`, `/amanha`, `/semana`, `/buscar`, `/criar`, `/concluir`, `/cancelar`, `/undo`, `/help`, `/start`
  - `src/lib/telegram-bot/index.ts` — dispatcher + handler de `callback_query` (preview inline)

**Decisões tomadas:**
- **Fetch puro, sem telegraf** — já tínhamos `fetch` em `telegram.ts`; manter consistência e zero dep nova
- **NLP com Claude em vez de regex/keywords** — coerente com a stack (já usado em file/voice event); `parseChatIntent` é separado de `extractEventFieldsFromMedia` porque prompt otimizado pra conteúdo colado não serve pra frases curtas de chat
- **Preview com botões inline** — `callback_query` handler adicionado no v1 a pedido do Felipe (em vez de criar-direto + /undo)
- **`TELEGRAM_USER_ID` obrigatório** — se a env sumir, bot para tudo (default seguro)
- **`X-Telegram-Bot-Api-Secret-Token` nativo** — header padrão do `setWebhook`, em vez de inventar header custom
- **Estado de undo/pending em memória** — TTL curto (60s/5min), restart perde (aceitável)
- **`createEvent` sem `isAllDay`** — campo derivado do `startTime`/`endTime` (date vs dateTime) em `CreateTaskInput`; removido na chamada
- **Set/Map iter trocados por `forEach`** — tsconfig do Next sem `target` (defaulta es5); iteração direta falhava type-check

**Próximos passos:**
- Testar localmente com `ngrok` + `npm run dev` (validar `/hoje`, criação por NLP, undo)
- Em produção: adicionar envs no EasyPanel, fazer commit+push, verificar `[TELEGRAM] webhook registrado: <url>` nos logs do boot
- Pegar `TEGRAM_USER_ID` via `https://api.telegram.org/bot<TOKEN>/getUpdates` antes do primeiro `setWebhook`
- Possíveis melhorias (segundo corte): edição via NLP depois do preview, paginação de listas grandes, mover entre calendários, recorrência via chat, undo persistente em arquivo

---

**O que foi feito:**

1. **Lembrete configurável por evento** — Campo de lembrete na criação (`TaskForm`) e edição (`EventPopover`), com opções 5/10/15/30min, 1h/2h/1dia + "Outro…" em minutos personalizados. Persistido em `extendedProperties.private.flowReminderMinutes` (não usa o `reminders` nativo do Google, para não duplicar aviso com o notifier próprio do Flow).
2. **Notificador do Flow respeita o lembrete por evento** — `sendDueNotifications()` deixou de ter janela fixa (4–6 min antes de todo evento) e agora dispara no minuto exato de `startTime - reminderMinutes` de cada evento (janela ±1min, cron roda a cada minuto). Passou a buscar eventos de hoje **e amanhã** (`shiftDateKey`) para cobrir o lembrete de 1 dia antes. Chave de dedup em `.notified-today.json` ganhou o sufixo `#{minutos}`.
3. Eventos sem `reminderMinutes` gravado continuam notificando a 5 min antes (default preservado — sem regressão nos eventos já existentes).

**Arquivos modificados:**
- `src/lib/reminder.ts` — novo módulo: `DEFAULT_REMINDER_MINUTES`, `REMINDER_OPTIONS`, `parseReminderProp`, `serializeReminder`, `formatReminderLead`
- `src/types/task.ts` — `reminderMinutes?: number | null` em `FlowTask`, `CreateTaskInput`, `UpdateTaskInput`
- `src/lib/google-calendar.ts` — `mapEvent` lê `flowReminderMinutes`; `createEvent`, `updateEvent` (incluindo o caminho `thisAndFollowing`) gravam
- `src/app/api/tasks/[eventId]/route.ts` — `reminderMinutes` incluído no gate `hasUpdateFields`
- `src/components/tasks/TaskForm.tsx` — UI de lembrete (grid de chips + campo "Outro…"), só na criação
- `src/components/calendar/EventPopover.tsx` — UI de lembrete no modo edição; linha "🔔 X antes" no modo leitura
- `src/lib/notifier.ts` — gatilho por evento em vez de janela fixa global

**Decisões tomadas:**
- Notificador do Flow (Web Push + Telegram) em vez do `reminders` nativo do Google — evita dois avisos para o mesmo evento e reaproveita o canal Telegram já existente
- `undefined` = default do Flow (5min, comportamento antigo), `null` = lembrete desligado — evita reescrever `extendedProperties` em todos os eventos já criados

**Próximos passos:** testar manualmente no `npm run dev` — criar/editar evento com cada opção de lembrete e confirmar chegada (ou ausência) do aviso no Telegram; não testado contra o Google Calendar real nesta sessão, só validação de tipos e build.

---

### 2026-08-10

**O que foi feito:**

1. **Migração pula fim de semana para o TI CF Contabilidade** — Eventos pendentes desse calendário não são mais empurrados pela migração automática/manual para sábado ou domingo: se a origem é dia útil, o destino avança direto para a próxima segunda (`toNextBusinessDateKey`). Se o evento já estava no fim de semana (colocado lá manualmente), o fluxo segue normal (sábado→domingo, domingo→segunda) — colocar evento desse calendário no fim de semana continua permitido manualmente.
2. Predicado `isBusinessHoursCalendar()` (antes privado em `calendarLayout.ts`, usado só pelo auto-fit 08h-18h) virou export único em `pillar-config.ts`, reaproveitado pela migração.
3. Também atualizado o Claude Code CLI (`2.1.220` → `2.1.227`).

**Arquivos modificados:**
- `src/lib/pillar-config.ts` — export `isBusinessHoursCalendar()`
- `src/components/calendar/calendarLayout.ts` — importa de `pillar-config` em vez de definir localmente
- `src/lib/timezone.ts` — `getWeekdayForDateKey`, `isWeekendDateKey`, `toNextBusinessDateKey`
- `src/lib/migration.ts` — `resolveTargetDateKey()` por evento nos loops timed/all-day; `MigrationDiagnostics.deferredToBusinessDay`; anotação "(dia útil, YYYY-MM-DD)" no `details` do toast quando o evento desvia

**Decisões tomadas:**
- Regra restrita ao match `"cf contabilidade"` (mesmo predicado do horário comercial) — outros calendários seguem +1 dia corrido
- Vale também no botão manual de migrar da UI (que sempre manda `fromDate`/`toDate`) — "manual" na regra do usuário significa criar/arrastar evento direto no calendário, não o botão de migração
- `cron.ts` e a rota `/api/cron/migrate` não mudaram — a regra fica isolada dentro de `runMigration`

**Próximos passos:** testar manualmente no `npm run dev` com um evento pendente do TI CF Contabilidade numa sexta-feira (não testado contra o Google Calendar real nesta sessão — só validação de tipos, build e lógica isolada).

**Commits:** `43b868b`

---

### 2026-08-04

**O que foi feito:**

1. **Registrar vários eventos a partir de um único print/texto/voz** — `extractEventFieldsFromMedia()` (`claude-event-parser.ts`) agora retorna uma lista de eventos (schema `{ events: [...] }`) em vez de um único objeto; a IA extrai todos os eventos presentes em um print (ex.: post de divulgação com várias datas), com regra explícita para "21 e 22 de agosto, 08h às 20h" virar 2 itens (um por dia). Vale tanto pro fluxo de arquivo/imagem/texto (FAB ciano) quanto pro de voz (FAB roxo) — ditar mais de um evento na mesma gravação também extrai a lista.
2. **Fluxo de revisão: fila de `TaskForm`, não lista com checkbox** — Primeira versão mostrava uma tela de revisão em lista (checkbox + campos básicos inline); trocada por uma fila de modais `TaskForm` completos (duração rápida, pilar, categoria O/E/D, convidados, recorrência, importante, descrição, detecção de conflito) — um evento por vez, com "Novo evento — N de M" + bolinhas de progresso no cabeçalho e rodapé "Pular" / "Criar e próximo". `key={queue-${queueIndex}}` no `TaskForm` garante remontagem entre eventos (sem vazar estado de um pro outro). X no topo encerra a fila inteira; toast final reporta criados + descartados.
3. **Fix produção: `maxItems` rejeitado pela API da Anthropic** — `output_config.format.schema` não aceita `maxItems` em propriedade `array`; causava 400 em toda extração (print e texto) em produção. Removido do schema.

**Arquivos modificados:**
- `src/lib/claude-event-parser.ts` — schema em lista (`EVENT_OBJECT_SCHEMA` + wrapper `events`), prompt com regra de eventos múltiplos/multi-dia (mídia e voz)
- `src/app/api/file-event/parse/route.ts`, `src/app/api/voice-event/parse/route.ts` — retornam `{ events, parsed: events[0] }`
- `src/components/calendar/FileCaptureModal.tsx` — `onMultipleResults` no lugar da revisão em lista
- `src/components/calendar/VoiceCaptureModal.tsx` — `onMultipleResults`, mesmo tratamento do file capture
- `src/components/tasks/TaskForm.tsx` — props `queue`/`onSkip`, cabeçalho e rodapé em modo fila
- `src/components/calendar/CalendarView.tsx` — `startEventQueue`/`advanceQueue`/`cancelQueue`/`finishQueue` compartilhados entre print/texto e voz

**Decisões tomadas:**
- Fila de `TaskForm` em vez de lista com checkbox — lista só expunha 4 campos, o form tem todas as opções
- Voz reaproveita a mesma infraestrutura de fila do file capture (`startEventQueue` genérico) — sem duplicar lógica
- "Pular" descarta só aquele evento e avança; só o X do topo encerra a fila inteira

**Próximos passos:** testar manualmente a fila de voz com mais de um evento ditado (não testado ao vivo nesta sessão).

**Commits:** `a25f94a`, `279638c`, `3d0ec84`, `84e4590`

---

### 2026-08-03

**O que foi feito:**

1. **Criação de evento por texto colado + drag&drop/paste de arquivo** — `FileCaptureModal` reescrito de "recebe File e já dispara upload" para modal de captura completo com estado inicial (`idle`): dropzone com `onDragOver/onDrop`, botão "Escolher arquivo" (abre `<input type="file">` que migrou do `CalendarView` pra dentro do modal), `onPaste` no container captura imagem colada (Ctrl+V) do clipboard, e textarea para colar texto (mensagem, e-mail, convite). Preview de imagem via `URL.createObjectURL` ou chip com extensão para outros tipos. Validação client-side (10 MB, tipos aceitos) antes de enviar. "Tentar de novo" no erro volta ao `idle` preservando o conteúdo, em vez de reenviar cego.
2. **API `/api/file-event/parse`** — aceita `text` no `FormData` como alternativa a `file`; monta `MediaInput{ kind: "text" }` (trim + teto de 20.000 chars) sem passar pelas checagens de arquivo.
3. **Prompt do Claude** (`claude-event-parser.ts`) — `intro` do modo `"media"` ajustado para mencionar "texto colado" como origem possível, além de imagem/PDF/arquivo.
4. **`CalendarView.tsx`** — FAB ciano agora abre o modal direto (`showCapture: boolean` substitui `capturingFile: File | null` + `fileCaptureInputRef`), sem mais seletor de arquivo nativo direto no clique.

**Arquivos modificados:**
- `src/components/calendar/FileCaptureModal.tsx` — reescrito
- `src/components/calendar/CalendarView.tsx` — estado `showCapture`, FAB, remoção do input solto
- `src/app/api/file-event/parse/route.ts` — suporte a `text` no FormData
- `src/lib/claude-event-parser.ts` — ajuste de prompt

**Decisões tomadas:**
- Um único ponto de entrada (FAB ciano) para arquivo/imagem/texto, em vez de FAB novo dedicado a texto — evita poluir a pilha de FABs
- `onPaste` no container do modal (não no `document`) — evita captura de paste em outros contextos da app quando o modal não está aberto
- Arquivo tem precedência sobre texto se os dois estiverem preenchidos no submit
- Sem suporte a múltiplas imagens/anexo real no evento — fora de escopo, `extractEventFieldsFromMedia` monta um único bloco de mídia

**Próximos passos:** testar manualmente no `npm run dev` (colar texto, colar print, arrastar arquivo, seletor, inclusive no iPhone) — não testado nesta sessão.

---

### 2026-07-07

**O que foi feito:**

1. **Reorganizador (auto-fit) não aloca entre 00h e 06h** — Função `packDayEvents()` em `src/components/calendar/calendarLayout.ts` agora respeita piso de 06h para alocação. Âncora (1º evento do dia) desloca para 06h se começar antes, mantendo duração original. Eventos subsequentes seguem naturalmente via `cursor = prev.newEnd`, já ≥ 06h.

**Arquivos modificados:**
- `src/components/calendar/calendarLayout.ts` — constante `WORK_DAY_START_HOUR = 6`, cálculo de piso, lógica de âncora com `Math.max(origStart, floorMs)`

**Decisões tomadas:**
- Piso de 06h aplicado apenas na âncora, não em todos os eventos — simplifica lógica e os subsequentes habilmente cascata
- Grid de renderização (`DAY_START: 0`) mantém 00h–23h — eventos criados manualmente na madrugada ainda aparecem, só o reorganizador respeita piso

**Próximos passos:** nenhum pendente.

---

### 2026-07-06

**O que foi feito:**

1. **Notificações apenas 5 min antes de cada evento** — Removido gatilho duplo (pré-aviso + na hora) mantendo apenas alerta único ~5 min antes do início. Janela ajustada de 9–11 min para 4–6 min em `sendDueNotifications()`. Bloco de notificação "na hora" (±1 min) removido completamente.

**Arquivos modificados:**
- `src/lib/notifier.ts` — janela pré-aviso 4–6 min, texto atualizado, gatilho de início removido
- `CLAUDE.md` — atualizada documentação sobre gatilho único (seção "Web Push + Telegram")

**Decisões tomadas:**
- Gatilho único em 4–6 min (em vez de dois: 9–11 min + ±1 min) — cobrindo dedup por `{id}@{startTime}` apenas
- Chave de dedup `{id}@{startTime}:start` não mais necessária — simplificação da lógica

**Próximos passos:** nenhum pendente.

---

### 2026-06-23

**O que foi feito:**

1. **Notificações via Telegram** — Sistema completo de alertas no Telegram integrado ao cron existente:
   - Novo módulo `src/lib/telegram.ts`: `sendTelegramMessage(text)` via `fetch` nativo, no-op silencioso se vars não configuradas.
   - `src/lib/notifier.ts` reestruturado: guards do Web Push viram flags (`pushEnabled`), não `return` antecipado — Telegram funciona mesmo sem VAPID. Dois gatilhos por evento: **pré-aviso** (9–11 min antes, ⏰) e **na hora** (±1 min do início, 🔔). Ambos enviam Telegram + Web Push.
   - `.env.example` atualizado com `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` e VAPID vars (que faltavam).
   - Vars de ambiente: `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` — injetadas no EasyPanel.

2. **Fix: rearmar notificação ao reagendar/mover evento** — A chave de dedup em `.notified-today.json` incluía apenas `task.id`, bloqueando reenvio após move. Corrigido para `{id}@{startTime}` e `{id}@{startTime}:start` — se o horário muda, a chave muda e a notificação rearma.

**Arquivos modificados:**
- `src/lib/telegram.ts` — novo módulo
- `src/lib/notifier.ts` — dois gatilhos, guards como flags, dedup por horário
- `.env.example` — TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, VAPID vars

**Decisões tomadas:**
- Single-user → destino Telegram via env vars (sem UI de cadastro de chat)
- Ambos os gatilhos (pré e início) saem nos dois canais (Telegram + Web Push)
- Chave de dedup inclui `startTime` para rearmar ao reagendar

**Próximos passos:** nenhum pendente.

---

### 2026-06-15

**O que foi feito:**

1. **Bloqueio de criação em horário ocupado** — `TaskForm` recebe `existingTasks?: FlowTask[]` do `CalendarView`. A cada mudança de `startTime`/`endTime`, `findConflicts()` detecta sobreposição. Se houver conflito: aviso vermelho inline com nome do evento ocupado + chips clicáveis `"1h · 14:30"` com próximo slot livre por duração (15m/30m/1h/1,5h/2h via `suggestFreeSlots()`). `handleSubmit` bloqueia a criação enquanto houver conflito. Cobre clique na grade, voz/IA e botão `+`.

2. **Indicador visual de conflito (eventos sobrepostos/migrados)** — Eventos pendentes que se sobrepõem recebem ícone ⚠ âmbar no título em todos os modos do DayView (grid, lista, agenda, prioridade, favoritos) e um banner âmbar no topo do dia. Cálculo centralizado em `getConflictIds(tasks)` no `CalendarView` via `useMemo`. Migração continua preservando horário original — o usuário resolve manualmente.

3. **Conflito no EventPopover** — Ícone ⚠ no título do popover + bloco âmbar "Horário em conflito" com chips de sugestão de horário livre, exibidos no modo leitura. Props `hasConflict` e `existingTasks` adicionadas.

4. **Remoção da aba Prioridade** — Grid de abas do DayView voltou para 4 colunas (Lista / Favoritos / Grade / Agenda). Código do `PriorityView` mantido inativo.

5. **Helpers em `calendarLayout.ts`** — `eventsConflict`, `findConflicts`, `suggestFreeSlots`, `getConflictIds`, `SLOT_DURATIONS` adicionados como funções puras reutilizáveis.

**Arquivos modificados:**
- `src/components/calendar/calendarLayout.ts` — helpers de conflito e sugestão
- `src/components/tasks/TaskForm.tsx` — prop `existingTasks`, detecção + bloqueio + chips de sugestão
- `src/components/calendar/CalendarView.tsx` — `conflictIds` via `useMemo`, props para DayView/EventPopover/TaskForm
- `src/components/calendar/DayView.tsx` — `ConflictIcon`, banner âmbar, ícone por evento em todos os modos, prop `conflictIds`
- `src/components/tasks/TaskBlock.tsx` — prop `hasConflict`, ícone âmbar no card (denso e normal)
- `src/components/calendar/EventPopover.tsx` — props `hasConflict`/`existingTasks`, ícone no título, bloco de conflito com sugestões

**Decisões tomadas:**
- Criação manual bloqueada; migração não é alterada (mantém horário original, sinaliza visualmente)
- `getConflictIds` ignora all-day, cancelados, recusados e concluídos — só eventos acionáveis
- Sugestões de slot usam `suggestFreeSlots` com `excludeId` para ignorar o próprio evento no popover
- Aba Prioridade removida da UI (código mantido para reativar se necessário)

**Próximos passos:** redeploy no EasyPanel para entrar em produção.

---

## 7. Histórico de Sessões Anteriores

- **2026-06-12** — Encerrar recorrência ao editar (`removeRecurrence`, UNTIL inclusivo); ícone de recorrência no popover; dedup de convites por `iCalUID` com prioridade de RSVP.
- **2026-06-11 (s4)** — Fix: eventos de convite não apareciam (`showHiddenInvitations: true`); migração exclui `declined`.
- **2026-06-11 (s3)** — Scope dialog para RSVP em recorrentes (este/seguintes/todos); divisão visual 12h na Lista.
- **2026-06-11 (s2)** — Voz IA v2 (prompt enriquecido, FAB sparkle, endpoint em 2 fases); métricas de dias em aberto por `startTime`; escopo este/seguintes/todos na edição de recorrentes; divisão visual 12h no calendário.
- **2026-06-11 (s1)** — Criação de evento por voz + IA (Whisper-1 + GPT-4o-mini), FAB roxo, `VoiceCaptureModal`.
- **2026-06-09** — Fix campo de data no `EventPopover` (mobile); notificações Web Push via PWA (`sw.js`, push-store, push-client, notifier, cron); fix VAPID key servida em runtime (não `NEXT_PUBLIC_`).
- **2026-06-08 (s2)** — Fix auto-scroll "Agora" no modo Lista com `scrollIntoView` + `scrollMarginTop`.
- **2026-06-08 (s1)** — Recorrência ao editar evento (toggle "Repetir" no `EventPopover`); textarea de descrição redimensionável.
- **2026-06-05 (s2)** — Diálogo de exclusão de evento recorrente (este/seguintes/todos); ícone de recorrência nos cards; fix auto-scroll double-rAF; cor do calendário DevPoint.
- **2026-06-05 (s1)** — Tags D/O/E; Revisão Semanal; detecção de Operacional Repetitivo; 4 Pilares no dashboard.
- **2026-06-04** — Métrica "Dias em aberto"; aba Prioridade; `flowCompletedAt`; card "Tempo médio até concluir" no dashboard.
- **2026-06-01** — Busca insensível a acentos/maiúsculas; fix "dossie" não encontrava "Dossiê"; setas de navegação fixas no header; auto-scroll confiável.
- **2026-05-26** — Auto-scroll para hora atual no modo Lista.
- **2026-04-18 (s2)** — Estrela branca para eventos importantes; nome do calendário em branco (`text-white/70`).
- **2026-04-18 (s1)** — Dashboard de desempenho (heatmap anual, barras mensais, streak), endpoint `/api/stats`, toggle calendário/dashboard no header, recorrência no formulário de criação (RRULE).
- **2026-04-17** — Flag "Importante" com estrela dourada (`colorId: "5"`, `flowImportant` em extendedProperties), ícone de estrela em todas as views, UI otimista. Fix deploy: commit manual necessário.
- **2026-04-13** — Fix migração com calendários compartilhados (`reader`), fix timezone Alpine (`% 24`), Cache-Control no-store, ícone de convidados em todas as views, view "Agenda" no DayView (agrupada por calendário com colapso).
- **Até 2026-04-12** — Criação do projeto, auth por usuário/senha substituindo Google OAuth login, views de calendário (dia/semana/3dias/mês), grade e lista, busca, migração automática e manual de eventos, drag & drop, RSVP, recurrence display, toggle grade/lista por view, FAB, auto-expand de descrições, filtros de busca case/accent insensitive.
