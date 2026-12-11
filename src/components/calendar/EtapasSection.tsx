"use client";

import { useCallback, useEffect, useState } from "react";
import type { Etapa, StatusEtapa } from "@/lib/etapas";

interface PlanoResposta {
  meta?: string;
  prazo?: string;
  etapas: Etapa[];
  progresso: string;
  proximoPasso: Etapa | null;
  ritmo?: { esperado: number; real: number; atrasado: boolean };
  sugerirDividir?: boolean;
}

const ICONE: Record<StatusEtapa, string> = { pendente: "○", em_andamento: "◐", concluida: "✓", pulada: "↷" };
const COR: Record<StatusEtapa, string> = {
  pendente: "text-[#9aa0a6]",
  em_andamento: "text-[#4dd0e1]",
  concluida: "text-emerald-400",
  pulada: "text-amber-400",
};

function formatarData(d?: string) {
  if (!d) return "";
  const [, m, dia] = d.split("-");
  return `${dia}/${m}`;
}

/** Área de etapas dentro do evento: acompanhar, concluir/pular/adiar e editar o cronograma. */
export function EtapasSection({ eventId }: { eventId: string }) {
  const [plano, setPlano] = useState<PlanoResposta | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [editando, setEditando] = useState(false);
  const [meta, setMeta] = useState("");
  const [prazo, setPrazo] = useState("");
  const [rascunho, setRascunho] = useState<Etapa[]>([]);

  const url = `/api/etapas/${encodeURIComponent(eventId)}`;

  const carregar = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error();
      setPlano(await res.json());
      setError("");
    } catch {
      setError("Não foi possível carregar as etapas.");
    } finally {
      setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    setEditando(false);
    setAviso("");
    void carregar();
  }, [carregar]);

  async function chamar(init: RequestInit): Promise<PlanoResposta | null> {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
      const corpo = await res.json();
      if (!res.ok) throw new Error(corpo?.error ?? "Falha ao salvar");
      setPlano(corpo);
      return corpo;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao salvar");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function acao(etapaId: string, tipo: "concluir" | "pular" | "adiar" | "iniciar") {
    const r = await chamar({ method: "POST", body: JSON.stringify({ etapaId, acao: tipo }) });
    setAviso(r?.sugerirDividir ? "Adiada 2 vezes: considere dividir esse passo em algo menor (Editar)." : "");
  }

  function abrirEdicao() {
    setMeta(plano?.meta ?? "");
    setPrazo(plano?.prazo ?? "");
    setRascunho((plano?.etapas ?? []).map((e) => ({ ...e })));
    setEditando(true);
  }

  async function salvar() {
    const r = await chamar({
      method: "PUT",
      body: JSON.stringify({
        meta: meta.trim() || null,
        prazo: prazo || null,
        etapas: rascunho.filter((e) => e.titulo.trim()),
      }),
    });
    if (r) setEditando(false);
  }

  function mover(i: number, delta: -1 | 1) {
    setRascunho((lista) => {
      const j = i + delta;
      if (j < 0 || j >= lista.length) return lista;
      const copia = [...lista];
      [copia[i], copia[j]] = [copia[j], copia[i]];
      return copia;
    });
  }

  function alterar(i: number, parte: Partial<Etapa>) {
    setRascunho((lista) => lista.map((e, k) => (k === i ? { ...e, ...parte } : e)));
  }

  function inserirDepois(i: number) {
    setRascunho((lista) => {
      const copia = [...lista];
      copia.splice(i + 1, 0, {
        id: "",
        titulo: "",
        status: "pendente",
        quem: "usuario",
        adiamentos: 0,
      });
      return copia;
    });
  }

  if (loading) return null;
  const vazio = !plano || plano.etapas.length === 0;
  if (vazio && !editando) {
    return (
      <div className="space-y-1">
        <p className="text-xs uppercase tracking-wide text-[#9aa0a6]">Etapas</p>
        <button
          type="button"
          onClick={abrirEdicao}
          className="text-xs text-[#4dd0e1] hover:underline"
        >
          + Criar cronograma
        </button>
        {error && <p className="text-xs text-red-400">{error}</p>}
      </div>
    );
  }

  const inputCls =
    "w-full bg-[#202124] border border-[#5f6368] rounded px-2 py-1 text-sm text-[#e8eaed] focus:outline-none focus:border-[#4dd0e1]";

  if (editando) {
    return (
      <div className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-[#9aa0a6]">Etapas — editando</p>
        <input className={inputCls} placeholder="Meta (resultado esperado)" value={meta} onChange={(e) => setMeta(e.target.value)} />
        <label className="flex items-center gap-2 text-xs text-[#9aa0a6]">
          Prazo
          <input type="date" className={`${inputCls} w-auto`} value={prazo} onChange={(e) => setPrazo(e.target.value)} />
        </label>
        <ul className="space-y-2">
          {rascunho.map((e, i) => (
            <li key={e.id || `novo-${i}`} className="flex items-start gap-1">
              <div className="flex-1 space-y-1">
                <input
                  className={inputCls}
                  placeholder="Passo concreto, começando com verbo"
                  value={e.titulo}
                  onChange={(ev) => alterar(i, { titulo: ev.target.value })}
                />
                <input
                  type="date"
                  className={`${inputCls} w-auto text-xs`}
                  value={e.previsto ?? ""}
                  onChange={(ev) => alterar(i, { previsto: ev.target.value || undefined })}
                />
              </div>
              <div className="flex flex-col text-xs text-[#9aa0a6]">
                <button type="button" title="Subir" onClick={() => mover(i, -1)} className="hover:text-[#e8eaed]">▲</button>
                <button type="button" title="Descer" onClick={() => mover(i, 1)} className="hover:text-[#e8eaed]">▼</button>
              </div>
              <div className="flex flex-col text-xs">
                <button type="button" title="Dividir: nova etapa abaixo" onClick={() => inserirDepois(i)} className="text-[#4dd0e1] px-1">＋</button>
                <button
                  type="button"
                  title="Remover"
                  onClick={() => setRascunho((l) => l.filter((_, k) => k !== i))}
                  className="text-red-400 px-1"
                >
                  ✕
                </button>
              </div>
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <button type="button" onClick={() => inserirDepois(rascunho.length - 1)} className="text-xs text-[#4dd0e1] hover:underline">
            + Etapa
          </button>
          <span className="flex-1" />
          <button type="button" onClick={() => setEditando(false)} className="text-xs text-[#9aa0a6]">
            Cancelar
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={salvar}
            className="text-xs px-3 py-1 rounded bg-[#4dd0e1] text-[#202124] disabled:opacity-50"
          >
            Salvar
          </button>
        </div>
        {error && <p className="text-xs text-red-400">{error}</p>}
      </div>
    );
  }

  const p = plano!;
  const total = p.etapas.length;
  const feitas = p.etapas.filter((e) => e.status === "concluida" || e.status === "pulada").length;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs uppercase tracking-wide text-[#9aa0a6]">Etapas</p>
        <button type="button" onClick={abrirEdicao} className="text-xs text-[#4dd0e1] hover:underline">
          Editar
        </button>
      </div>
      <div className="h-1.5 rounded bg-[#3c4043] overflow-hidden">
        <div className="h-full bg-emerald-400" style={{ width: `${total ? (feitas / total) * 100 : 0}%` }} />
      </div>
      <p className="text-xs text-[#9aa0a6]">
        {p.progresso}
        {p.prazo ? ` · prazo ${formatarData(p.prazo)}` : ""}
        {p.ritmo && p.ritmo.esperado > 0 ? ` · ritmo ${p.ritmo.real}/${p.ritmo.esperado}` : ""}
      </p>
      {p.meta && <p className="text-xs text-[#e8eaed]">Meta: {p.meta}</p>}
      {p.ritmo?.atrasado && (
        <p className="text-xs text-amber-400">Abaixo do ritmo previsto. Replaneje datas ou divida etapas.</p>
      )}
      <ul className="space-y-1">
        {p.etapas.map((e) => {
          const ehProximo = p.proximoPasso?.id === e.id;
          return (
            <li key={e.id} className="text-sm">
              <div className="flex items-start gap-2">
                <span className={`${COR[e.status]} w-4 text-center`}>{ICONE[e.status]}</span>
                <span
                  className={`flex-1 break-words ${
                    e.status === "concluida" ? "line-through text-[#9aa0a6]" : "text-[#e8eaed]"
                  } ${ehProximo ? "font-medium" : ""}`}
                >
                  {e.titulo}
                  {e.responsavel ? <span className="text-[#4dd0e1]"> · {e.responsavel}</span> : null}
                  {e.quem === "visao" ? <span className="text-[#9aa0a6]"> · Visão faz</span> : null}
                  {e.previsto ? <span className="text-[#9aa0a6]"> · {formatarData(e.previsto)}</span> : null}
                </span>
              </div>
              {ehProximo && (
                <div className="ml-6 mt-1 flex gap-3 text-xs">
                  <button type="button" disabled={busy} onClick={() => acao(e.id, "concluir")} className="text-emerald-400 hover:underline disabled:opacity-50">
                    Feito
                  </button>
                  <button type="button" disabled={busy} onClick={() => acao(e.id, "adiar")} className="text-[#9aa0a6] hover:underline disabled:opacity-50">
                    Adiar
                  </button>
                  <button type="button" disabled={busy} onClick={() => acao(e.id, "pular")} className="text-amber-400 hover:underline disabled:opacity-50">
                    Pular
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {aviso && <p className="text-xs text-amber-400">{aviso}</p>}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}
