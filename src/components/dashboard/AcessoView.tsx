"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChavePublica, Permissao } from "@/lib/api-keys";

interface Agenda {
  id: string;
  nome: string;
  cor: string | null;
}

interface Resposta {
  chaves: ChavePublica[];
  agendas: Agenda[];
  googleConectado: boolean;
  enderecos: { mcp: string; api: string };
}

interface ValorRevelado {
  nome: string;
  valor: string;
}

function formatarData(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function CopiarBotao({ texto, rotulo = "Copiar" }: { texto: string; rotulo?: string }) {
  const [copiado, setCopiado] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(texto);
          setCopiado(true);
          setTimeout(() => setCopiado(false), 1500);
        } catch {
          // clipboard bloqueado (http sem permissão) — o texto continua selecionável
        }
      }}
      className="px-2.5 py-1 rounded-md text-xs bg-[#3c4043] text-[#e8eaed] hover:bg-[#4a4d51] transition-colors flex-shrink-0"
    >
      {copiado ? "Copiado" : rotulo}
    </button>
  );
}

function SeletorAgendas({
  agendas,
  valor,
  onChange,
}: {
  agendas: Agenda[];
  valor: string[] | null;
  onChange: (v: string[] | null) => void;
}) {
  const todas = valor === null;
  return (
    <div className="space-y-1.5">
      <label className="flex items-center gap-2 text-sm text-[#e8eaed] cursor-pointer">
        <input
          type="checkbox"
          checked={todas}
          onChange={(e) => onChange(e.target.checked ? null : agendas.map((a) => a.id).slice(0, 1))}
          className="accent-[#8ab4f8]"
        />
        Todas as agendas
      </label>
      {!todas && (
        <div className="pl-5 space-y-1">
          {agendas.map((a) => {
            const marcada = valor.includes(a.id);
            return (
              <label key={a.id} className="flex items-center gap-2 text-sm text-[#e8eaed] cursor-pointer">
                <input
                  type="checkbox"
                  checked={marcada}
                  onChange={() => {
                    const proximo = marcada ? valor.filter((id) => id !== a.id) : [...valor, a.id];
                    // Sem nenhuma marcada a chave ficaria sem acesso: o servidor recusa.
                    if (proximo.length > 0) onChange(proximo);
                  }}
                  className="accent-[#8ab4f8]"
                />
                <span
                  className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: a.cor ?? "#9aa0a6" }}
                />
                {a.nome}
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

function CartaoChave({
  chave,
  agendas,
  onMudar,
  onRotacionar,
  onExcluir,
}: {
  chave: ChavePublica;
  agendas: Agenda[];
  onMudar: (id: string, mudancas: Record<string, unknown>) => Promise<string | null>;
  onRotacionar: (chave: ChavePublica) => void;
  onExcluir: (chave: ChavePublica) => void;
}) {
  const [editando, setEditando] = useState(false);
  const [nome, setNome] = useState(chave.nome);
  const [escopo, setEscopo] = useState<string[] | null>(chave.agendas);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const nomes = useMemo(() => {
    if (chave.agendas === null) return null;
    return chave.agendas.map((id) => agendas.find((a) => a.id === id)?.nome ?? id);
  }, [chave.agendas, agendas]);

  async function salvar() {
    setSalvando(true);
    const falha = await onMudar(chave.id, { nome, agendas: escopo });
    setSalvando(false);
    if (falha) setErro(falha);
    else {
      setErro(null);
      setEditando(false);
    }
  }

  return (
    <div
      className={`rounded-xl border p-3 space-y-2.5 ${
        chave.ativa ? "bg-[#2a2b2e] border-[#3c4043]" : "bg-[#25262a] border-[#3c4043] opacity-70"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-[#e8eaed] truncate">{chave.nome}</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide ${
                chave.permissao === "escrita" ? "bg-[#f9ab00]/20 text-[#fdd663]" : "bg-[#8ab4f8]/20 text-[#8ab4f8]"
              }`}
            >
              {chave.permissao}
            </span>
            {!chave.ativa && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase bg-[#f28b82]/20 text-[#f28b82]">
                pausada
              </span>
            )}
          </div>
          <div className="text-xs text-[#9aa0a6] mt-0.5">
            <span className="font-mono">••••{chave.final}</span>
            {" · "}
            {chave.origem === "env" ? "vinculada (variável de ambiente)" : `gerada em ${formatarData(chave.criadaEm)}`}
            {" · "}último uso {formatarData(chave.ultimoUso)}
          </div>
        </div>
        <label className="flex items-center gap-1.5 text-xs text-[#9aa0a6] cursor-pointer flex-shrink-0">
          <input
            type="checkbox"
            checked={chave.ativa}
            onChange={(e) => void onMudar(chave.id, { ativa: e.target.checked })}
            className="accent-[#81c995]"
          />
          ativa
        </label>
      </div>

      {!editando ? (
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs text-[#9aa0a6] min-w-0">
            Compartilha:{" "}
            {nomes === null ? (
              <span className="text-[#e8eaed]">todas as agendas</span>
            ) : (
              <span className="text-[#e8eaed]">{nomes.join(", ")}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                setNome(chave.nome);
                setEscopo(chave.agendas);
                setEditando(true);
              }}
              className="px-2.5 py-1 rounded-md text-xs bg-[#3c4043] text-[#e8eaed] hover:bg-[#4a4d51]"
            >
              Editar
            </button>
            {chave.origem === "painel" && (
              <>
                <button
                  type="button"
                  onClick={() => onRotacionar(chave)}
                  className="px-2.5 py-1 rounded-md text-xs bg-[#3c4043] text-[#e8eaed] hover:bg-[#4a4d51]"
                >
                  Gerar novo valor
                </button>
                <button
                  type="button"
                  onClick={() => onExcluir(chave)}
                  className="px-2.5 py-1 rounded-md text-xs bg-[#f28b82]/15 text-[#f28b82] hover:bg-[#f28b82]/25"
                >
                  Apagar
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3 pt-1">
          <input
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            maxLength={60}
            className="w-full px-2.5 py-1.5 rounded-md bg-[#202124] border border-[#3c4043] text-sm text-[#e8eaed] outline-none focus:border-[#8ab4f8]"
          />
          <SeletorAgendas agendas={agendas} valor={escopo} onChange={setEscopo} />
          {erro && <p className="text-xs text-[#f28b82]">{erro}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditando(false)}
              className="px-3 py-1.5 rounded-md text-xs text-[#9aa0a6] hover:text-[#e8eaed]"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={salvando}
              onClick={() => void salvar()}
              className="px-3 py-1.5 rounded-md text-xs bg-[#8ab4f8] text-[#202124] font-medium disabled:opacity-60"
            >
              {salvando ? "Salvando…" : "Salvar"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function AcessoView() {
  const [dados, setDados] = useState<Resposta | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erroGeral, setErroGeral] = useState<string | null>(null);
  const [revelado, setRevelado] = useState<ValorRevelado | null>(null);

  const [criando, setCriando] = useState(false);
  const [novoNome, setNovoNome] = useState("");
  const [novaPermissao, setNovaPermissao] = useState<Permissao>("leitura");
  const [novoEscopo, setNovoEscopo] = useState<string[] | null>(null);
  const [erroCriar, setErroCriar] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await fetch("/api/acesso", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setDados(await res.json());
      setErroGeral(null);
    } catch {
      setErroGeral("Não foi possível carregar as chaves.");
    } finally {
      setCarregando(false);
    }
  }, []);

  // Recarrega toda vez que a aba é aberta.
  useEffect(() => {
    void carregar();
  }, [carregar]);

  /** Devolve a mensagem de erro, ou null se deu certo. */
  async function mudar(id: string, mudancas: Record<string, unknown>): Promise<string | null> {
    const res = await fetch(`/api/acesso/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mudancas),
    });
    const corpo = await res.json().catch(() => ({}));
    if (!res.ok) return corpo.error ?? "Não foi possível salvar.";
    await carregar();
    return null;
  }

  async function rotacionar(chave: ChavePublica) {
    if (!window.confirm(`Gerar um novo valor para "${chave.nome}"? O valor atual para de funcionar na hora.`)) return;
    const res = await fetch(`/api/acesso/${chave.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rotacionar: true }),
    });
    const corpo = await res.json().catch(() => ({}));
    if (!res.ok) {
      setErroGeral(corpo.error ?? "Não foi possível gerar o novo valor.");
      return;
    }
    setRevelado({ nome: chave.nome, valor: corpo.valor });
    await carregar();
  }

  async function excluir(chave: ChavePublica) {
    if (!window.confirm(`Apagar "${chave.nome}"? Quem usa essa chave perde o acesso.`)) return;
    const res = await fetch(`/api/acesso/${chave.id}`, { method: "DELETE" });
    if (!res.ok) {
      const corpo = await res.json().catch(() => ({}));
      setErroGeral(corpo.error ?? "Não foi possível apagar.");
      return;
    }
    await carregar();
  }

  async function criar() {
    setErroCriar(null);
    const res = await fetch("/api/acesso", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nome: novoNome, permissao: novaPermissao, agendas: novoEscopo }),
    });
    const corpo = await res.json().catch(() => ({}));
    if (!res.ok) {
      setErroCriar(corpo.error ?? "Não foi possível gerar a chave.");
      return;
    }
    setRevelado({ nome: corpo.chave.nome, valor: corpo.valor });
    setCriando(false);
    setNovoNome("");
    setNovaPermissao("leitura");
    setNovoEscopo(null);
    await carregar();
  }

  const agendas = dados?.agendas ?? [];

  return (
    <div className="flex flex-col flex-1 overflow-y-auto px-4 py-3 space-y-5">
      <div>
        <h2 className="text-base font-semibold text-[#e8eaed]">API e MCP</h2>
        <p className="text-xs text-[#9aa0a6] mt-0.5">
          Quem acessa a agenda de fora do app e o que cada chave enxerga.
        </p>
      </div>

      {erroGeral && (
        <div className="rounded-lg bg-[#f28b82]/15 text-[#f28b82] text-sm px-3 py-2">{erroGeral}</div>
      )}

      {revelado && (
        <div className="rounded-xl border border-[#81c995]/50 bg-[#81c995]/10 p-3 space-y-2">
          <p className="text-sm text-[#e8eaed]">
            Chave <strong>{revelado.nome}</strong> pronta. Copie agora — ela não aparece de novo.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-[#202124] text-xs text-[#81c995] font-mono break-all select-all">
              {revelado.valor}
            </code>
            <CopiarBotao texto={revelado.valor} />
          </div>
          <button
            type="button"
            onClick={() => setRevelado(null)}
            className="text-xs text-[#9aa0a6] hover:text-[#e8eaed]"
          >
            Já copiei, fechar
          </button>
        </div>
      )}

      {dados && (
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[#9aa0a6]">Endereços</h3>
          {[
            { rotulo: "MCP (conector do claude.ai)", valor: dados.enderecos.mcp },
            { rotulo: "API REST", valor: dados.enderecos.api },
          ].map((e) => (
            <div key={e.rotulo} className="flex items-center gap-2 rounded-lg bg-[#2a2b2e] px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-[11px] text-[#9aa0a6]">{e.rotulo}</div>
                <div className="text-xs text-[#e8eaed] font-mono truncate">{e.valor}</div>
              </div>
              <CopiarBotao texto={e.valor} />
            </div>
          ))}
          <p className="text-[11px] text-[#9aa0a6]">
            Autenticação: <span className="font-mono">Authorization: Bearer &lt;chave&gt;</span>. A chave de escrita
            também lê.
          </p>
        </section>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[#9aa0a6]">Chaves</h3>
          {!criando && (
            <button
              type="button"
              onClick={() => setCriando(true)}
              className="px-3 py-1.5 rounded-md text-xs bg-[#8ab4f8] text-[#202124] font-medium"
            >
              Gerar nova chave
            </button>
          )}
        </div>

        {criando && (
          <div className="rounded-xl border border-[#8ab4f8]/40 bg-[#2a2b2e] p-3 space-y-3">
            <input
              value={novoNome}
              onChange={(e) => setNovoNome(e.target.value)}
              maxLength={60}
              placeholder="Nome (ex.: Claude no celular, n8n, Yasmim)"
              className="w-full px-2.5 py-1.5 rounded-md bg-[#202124] border border-[#3c4043] text-sm text-[#e8eaed] outline-none focus:border-[#8ab4f8]"
            />
            <div className="flex gap-2">
              {(["leitura", "escrita"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setNovaPermissao(p)}
                  className={`flex-1 px-3 py-1.5 rounded-md text-xs border transition-colors ${
                    novaPermissao === p
                      ? "bg-[#8ab4f8]/20 border-[#8ab4f8] text-[#e8eaed]"
                      : "border-[#3c4043] text-[#9aa0a6] hover:text-[#e8eaed]"
                  }`}
                >
                  {p === "leitura" ? "Só leitura" : "Leitura e escrita"}
                </button>
              ))}
            </div>
            <div>
              <div className="text-xs text-[#9aa0a6] mb-1.5">O que essa chave enxerga</div>
              <SeletorAgendas agendas={agendas} valor={novoEscopo} onChange={setNovoEscopo} />
            </div>
            {erroCriar && <p className="text-xs text-[#f28b82]">{erroCriar}</p>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setCriando(false);
                  setErroCriar(null);
                }}
                className="px-3 py-1.5 rounded-md text-xs text-[#9aa0a6] hover:text-[#e8eaed]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void criar()}
                className="px-3 py-1.5 rounded-md text-xs bg-[#8ab4f8] text-[#202124] font-medium"
              >
                Gerar
              </button>
            </div>
          </div>
        )}

        {carregando && !dados && (
          <div className="flex justify-center py-6">
            <div className="w-5 h-5 border-2 border-[#8ab4f8]/30 border-t-[#8ab4f8] rounded-full animate-spin" />
          </div>
        )}

        {dados?.chaves.length === 0 && (
          <p className="text-sm text-[#9aa0a6]">Nenhuma chave configurada.</p>
        )}

        {dados?.chaves.map((c) => (
          <CartaoChave
            key={c.id}
            chave={c}
            agendas={agendas}
            onMudar={mudar}
            onRotacionar={(ch) => void rotacionar(ch)}
            onExcluir={(ch) => void excluir(ch)}
          />
        ))}

        {dados && !dados.googleConectado && (
          <p className="text-xs text-amber-300">
            Google Calendar desconectado: a lista de agendas não pôde ser carregada.
          </p>
        )}
      </section>
    </div>
  );
}
