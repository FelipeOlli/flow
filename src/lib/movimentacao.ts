/**
 * Estratégia de movimentação de evento entre agendas — lógica pura.
 *
 * O `events.move` do Google Calendar move **só eventos inteiros**: passar o id
 * de uma ocorrência isolada de série recorrente devolve erro 400. Por isso a
 * movimentação tem três caminhos, e este módulo decide qual usar.
 *
 * Sem imports de propósito (mesmo padrão de `secretaria-backend.ts`): o Node
 * lê o TypeScript direto nos testes e não resolve caminho relativo sem
 * extensão.
 */

/** Como o evento se comporta na origem. */
export type TipoEvento = "simples" | "ocorrencia" | "serie";

/** O que a movimentação deve fazer. */
export type EstrategiaMovimentacao =
  /** `events.move` direto — evento sem série. */
  | "mover"
  /** `events.move` no mestre — a série inteira vai. */
  | "mover-serie"
  /** Copia a ocorrência pro destino e apaga a ocorrência da origem. */
  | "copiar-e-apagar"
  /** Divide a série: a parte anterior fica, a daqui pra frente vai. */
  | "dividir-serie";

export interface ParametrosEstrategia {
  /** O evento pertence a uma série recorrente? */
  ehRecorrente: boolean;
  /** O id passado é o de uma ocorrência (e não o da série)? */
  ehOcorrencia: boolean;
  /** O id passado é o da série (mestre)? */
  ehMestre?: boolean;
  /** Escopo pedido: só esta ocorrência, esta e as seguintes, ou todas. */
  escopo: "esta" | "seguintes" | "todas";
}

export function decidirEstrategiaMovimentacao(
  params: ParametrosEstrategia
): EstrategiaMovimentacao {
  const { ehRecorrente, ehOcorrencia, ehMestre = false, escopo } = params;

  // Evento sem série: o move direto resolve, qualquer que seja o escopo.
  if (!ehRecorrente) return "mover";

  // O id é o da própria série. Não dá pra separar "esta ocorrência" a partir
  // do mestre — ele não aponta pra nenhuma ocorrência específica. Então a
  // série inteira vai.
  if (ehMestre) return "mover-serie";

  // "todas" — move a série inteira (o mestre é o alvo do move).
  if (escopo === "todas") return "mover-serie";

  // "esta" — só a ocorrência vai: copia pro destino e apaga da origem.
  if (escopo === "esta") return "copiar-e-apagar";

  // "seguintes" — divide a série em dois.
  return "dividir-serie";
}
