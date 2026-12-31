// Store de pedidos em memória da Forja Burger (demonstração).
//
// Regras do pipeline (quem valida é o servidor, nunca o cliente):
//   novo -> preparo -> saiu -> entregue   (sem pular etapa, sem voltar)
//   cancelado: só a partir de "novo" ou "preparo", sempre com motivo.
//
// KPIs (regra documentada):
//   pedidosHoje .... pedidos criados hoje (inclui cancelados: é demanda)
//   faturamento .... soma dos totais de pedidos NÃO cancelados de hoje
//                    (entregues + em andamento: é o que a casa vai receber)
//   ticketMedio .... faturamento / nº de pedidos não cancelados de hoje
//   tempoMedioPreparoMin ... média, nos pedidos entregues, do tempo entre
//                    entrar em "preparo" e entrar em "saiu" (minutos)
//   conectados ..... nº de telas WS conectadas (informado pelo servidor)
//   Os KPIs do dia são CONTADORES cumulativos da store: a limpeza do
//   quadro (prune) remove pedidos antigos da tela sem derrubar os
//   números do dia.
//
// Limites do quadro (prune): o quadro não cresce sem fim. Pedido
// entregue sai 10 min depois da entrega (e só os 8 mais recentes ficam);
// qualquer pedido some com 45 min de vida; o quadro visível tem no
// máximo 36 pedidos (saem os mais antigos primeiro, nunca o mais novo).

import { MENU, menuById, type MenuItem } from "./menu.js";

export type OrderStatus = "novo" | "preparo" | "saiu" | "entregue" | "cancelado";
export type OrderOrigin = "app" | "whatsapp" | "balcao" | "simulador";

export interface OrderLine {
  itemId: string;
  name: string;
  qty: number;
  unitPriceCents: number;
}

export interface Transition {
  status: OrderStatus;
  at: string; // ISO
  reason?: string;
}

export interface Order {
  id: number;
  lines: OrderLine[];
  totalCents: number;
  status: OrderStatus;
  origin: OrderOrigin;
  customer: string;
  createdAt: string; // ISO
  history: Transition[];
}

export interface FeedEvent {
  at: string; // ISO
  kind: "created" | "advanced" | "cancelled" | "system";
  text: string;
  orderId?: number;
}

export interface Kpis {
  pedidosHoje: number;
  faturamentoCents: number;
  ticketMedioCents: number;
  tempoMedioPreparoMin: number | null;
  conectados: number;
  emPreparo: number;
  aguardando: number;
  canceladosHoje: number;
}

export type StoreResult =
  | { ok: true; order: Order; event: FeedEvent }
  | { ok: false; error: string };

const NEXT: Partial<Record<OrderStatus, OrderStatus>> = {
  novo: "preparo",
  preparo: "saiu",
  saiu: "entregue",
};

export const STATUS_LABEL: Record<OrderStatus, string> = {
  novo: "Novo",
  preparo: "Em preparo",
  saiu: "Saiu para entrega",
  entregue: "Entregue",
  cancelado: "Cancelado",
};

const CUSTOMER_NAMES = [
  "Ana", "Bruno", "Carla", "Diego", "Elisa", "Fábio",
  "Gabi", "Hugo", "Igor", "Júlia", "Kaique", "Lara",
];
const ORIGINS: OrderOrigin[] = ["app", "whatsapp", "balcao"];

const MAX_EVENTS = 60;

export const LIMITS = {
  boardMax: 36, // pedidos visíveis (não cancelados) no quadro
  deliveredKeep: 8, // entregues recentes que permanecem no quadro
  deliveredTtlMs: 10 * 60_000, // entregue sai 10 min após a entrega
  staleTtlMs: 45 * 60_000, // qualquer pedido some com 45 min de vida
  cancelledKeep: 10, // cancelados guardados no histórico interno
};

export class OrderStore {
  private orders: Order[] = [];
  private events: FeedEvent[] = [];
  private nextId: number;
  private readonly now: () => Date;
  // Contadores cumulativos do dia (não caem quando o prune limpa o quadro)
  private createdTodayCount = 0;
  private validTodayCount = 0;
  private cancelledTodayCount = 0;
  private faturamentoTodayCents = 0;
  private prepDurationsMin: number[] = [];

  constructor(now: () => Date = () => new Date(), seed = true, firstId = 1041) {
    this.now = now;
    this.nextId = firstId;
    if (seed) this.seed();
    this.initCounters();
  }

  /**
   * Inicializa os contadores a partir dos pedidos presentes (seed).
   * Conta tudo que está no quadro na subida do servidor, sem filtro de
   * data: o seed é gerado minutos antes do boot e, perto da meia-noite,
   * o filtro por "hoje" zeraria KPIs de um quadro cheio.
   */
  private initCounters(): void {
    const todays = this.orders;
    this.createdTodayCount = todays.length;
    this.cancelledTodayCount = todays.filter((o) => o.status === "cancelado").length;
    const validos = todays.filter((o) => o.status !== "cancelado");
    this.validTodayCount = validos.length;
    this.faturamentoTodayCents = validos.reduce((s, o) => s + o.totalCents, 0);
    this.prepDurationsMin = [];
    for (const o of todays) {
      if (o.status !== "entregue") continue;
      const prep = o.history.find((h) => h.status === "preparo");
      const out = o.history.find((h) => h.status === "saiu");
      if (prep && out) {
        this.prepDurationsMin.push(
          (new Date(out.at).getTime() - new Date(prep.at).getTime()) / 60_000,
        );
      }
    }
  }

  // ------------------------------------------------------------ consultas

  list(): Order[] {
    return [...this.orders];
  }

  get(id: number): Order | undefined {
    return this.orders.find((o) => o.id === id);
  }

  feed(): FeedEvent[] {
    return [...this.events];
  }

  /** Pedidos por minuto nos últimos 30 min (índice 0 = 29 min atrás). */
  series(): { labels: string[]; counts: number[] } {
    const nowMs = this.now().getTime();
    const counts = new Array<number>(30).fill(0);
    const labels: string[] = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(nowMs - i * 60_000);
      labels.push(
        `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
      );
    }
    for (const o of this.orders) {
      const ageMin = Math.floor((nowMs - new Date(o.createdAt).getTime()) / 60_000);
      if (ageMin >= 0 && ageMin < 30) counts[29 - ageMin] += 1;
    }
    return { labels, counts };
  }

  kpis(conectados: number): Kpis {
    const faturamento = this.faturamentoTodayCents;
    return {
      pedidosHoje: this.createdTodayCount,
      faturamentoCents: faturamento,
      ticketMedioCents: this.validTodayCount
        ? Math.round(faturamento / this.validTodayCount)
        : 0,
      tempoMedioPreparoMin: this.prepDurationsMin.length
        ? Math.round(
            (this.prepDurationsMin.reduce((a, b) => a + b, 0) /
              this.prepDurationsMin.length) *
              10,
          ) / 10
        : null,
      conectados,
      emPreparo: this.orders.filter((o) => o.status === "preparo").length,
      aguardando: this.orders.filter((o) => o.status === "novo").length,
      canceladosHoje: this.cancelledTodayCount,
    };
  }

  /** Snapshot que o servidor manda no snapshot inicial e no /api/state. */
  snapshot(conectados: number) {
    const pipeline = this.orders.filter((o) => o.status !== "cancelado");
    const cancelled = this.orders.filter((o) => o.status === "cancelado");
    return {
      orders: pipeline,
      cancelled,
      events: this.feed(),
      kpis: this.kpis(conectados),
      series: this.series(),
      serverTime: this.now().toISOString(),
    };
  }

  // ------------------------------------------------------------ mutações

  createOrder(
    lines: OrderLine[],
    origin: OrderOrigin,
    customer: string,
    at: Date = this.now(),
  ): { order: Order; event: FeedEvent } {
    const total = lines.reduce((s, l) => s + l.qty * l.unitPriceCents, 0);
    const order: Order = {
      id: this.nextId++,
      lines,
      totalCents: total,
      status: "novo",
      origin,
      customer,
      createdAt: at.toISOString(),
      history: [{ status: "novo", at: at.toISOString() }],
    };
    this.orders.push(order);
    this.createdTodayCount += 1;
    this.validTodayCount += 1;
    this.faturamentoTodayCents += total;
    const event = this.pushEvent({
      at: at.toISOString(),
      kind: "created",
      orderId: order.id,
      text: `Pedido #${order.id} entrou (${originLabel(origin)} · ${customer})`,
    });
    return { order, event };
  }

  /** Monta um pedido aleatório coerente com o cardápio (gerador/simulador). */
  createRandomOrder(rng: () => number = Math.random): { order: Order; event: FeedEvent } {
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
    const chance = (p: number) => rng() < p;
    const byCat = (c: MenuItem["category"]) => MENU.filter((m) => m.category === c);

    const lines: OrderLine[] = [];
    const add = (item: MenuItem, qty: number) =>
      lines.push({ itemId: item.id, name: item.name, qty, unitPriceCents: item.priceCents });

    add(pick(byCat("burger")), chance(0.25) ? 2 : 1);
    if (chance(0.3)) add(pick(byCat("burger")), 1); // segundo burger, outro sabor
    const extras = byCat("adicional");
    const nExtras = chance(0.55) ? (chance(0.3) ? 2 : 1) : 0;
    for (let i = 0; i < nExtras; i++) add(pick(extras), 1);
    if (chance(0.65)) add(pick(byCat("acompanhamento")), 1);
    if (chance(0.75)) add(pick(byCat("bebida")), chance(0.3) ? 2 : 1);

    const origin = pick(ORIGINS);
    const customer = pick(CUSTOMER_NAMES);
    return this.createOrder(lines, origin, customer);
  }

  advance(id: number): StoreResult {
    const order = this.get(id);
    if (!order) return { ok: false, error: "pedido_nao_encontrado" };
    const next = NEXT[order.status];
    if (!next) {
      return {
        ok: false,
        error: order.status === "cancelado" ? "pedido_cancelado" : "sem_proxima_etapa",
      };
    }
    const at = this.now();
    order.status = next;
    order.history.push({ status: next, at: at.toISOString() });
    if (next === "saiu") {
      const prep = order.history.find((h) => h.status === "preparo");
      if (prep) {
        this.prepDurationsMin.push(
          (at.getTime() - new Date(prep.at).getTime()) / 60_000,
        );
      }
    }
    const event = this.pushEvent({
      at: at.toISOString(),
      kind: "advanced",
      orderId: order.id,
      text:
        next === "preparo"
          ? `Pedido #${order.id} entrou em preparo`
          : next === "saiu"
            ? `Pedido #${order.id} saiu para entrega`
            : `Pedido #${order.id} entregue`,
    });
    return { ok: true, order, event };
  }

  /**
   * Avança um pedido ativo aleatório (equipe simulada da demonstração).
   * Só pega pedidos há mais de 15s na etapa — nada voa instantaneamente.
   */
  advanceRandom(
    rng: () => number = Math.random,
  ): Extract<StoreResult, { ok: true }> | null {
    const nowMs = this.now().getTime();
    const active = this.orders.filter(
      (o) =>
        (o.status === "novo" || o.status === "preparo" || o.status === "saiu") &&
        nowMs - new Date(o.history[o.history.length - 1].at).getTime() > 15_000,
    );
    if (!active.length) return null;
    const pick = active[Math.floor(rng() * active.length)];
    const res = this.advance(pick.id);
    return res.ok ? res : null;
  }

  cancel(id: number, reason: string): StoreResult {
    const order = this.get(id);
    if (!order) return { ok: false, error: "pedido_nao_encontrado" };
    const motivo = (reason ?? "").trim();
    if (!motivo) return { ok: false, error: "motivo_obrigatorio" };
    if (order.status !== "novo" && order.status !== "preparo") {
      return { ok: false, error: "cancelamento_nao_permitido" };
    }
    const at = this.now();
    order.status = "cancelado";
    order.history.push({ status: "cancelado", at: at.toISOString(), reason: motivo });
    this.validTodayCount -= 1;
    this.faturamentoTodayCents -= order.totalCents;
    this.cancelledTodayCount += 1;
    const event = this.pushEvent({
      at: at.toISOString(),
      kind: "cancelled",
      orderId: order.id,
      text: `Pedido #${order.id} cancelado: ${motivo}`,
    });
    return { ok: true, order, event };
  }

  /**
   * Limpeza do quadro: remove pedidos antigos para a tela nunca crescer
   * sem fim. Os KPIs do dia NÃO mudam (são contadores cumulativos).
   * Retorna os pedidos removidos e, se houve remoção, um evento de feed.
   */
  prune(): { removed: Order[]; event: FeedEvent | null } {
    const nowMs = this.now().getTime();
    const removed: Order[] = [];
    const drop = (o: Order) => removed.push(o);

    const deliveredAt = (o: Order) =>
      new Date(o.history[o.history.length - 1].at).getTime();

    // 1) Entregues: TTL de 10 min após a entrega + só os 8 mais recentes
    const delivered = this.orders
      .filter((o) => o.status === "entregue")
      .sort((a, b) => deliveredAt(a) - deliveredAt(b));
    for (const o of delivered) {
      if (nowMs - deliveredAt(o) > LIMITS.deliveredTtlMs) drop(o);
    }
    const deliveredAlive = delivered.filter((o) => !removed.includes(o));
    for (const o of deliveredAlive.slice(0, Math.max(0, deliveredAlive.length - LIMITS.deliveredKeep))) {
      drop(o);
    }

    // 2) Qualquer pedido (não cancelado) com mais de 45 min de vida
    for (const o of this.orders) {
      if (o.status === "cancelado" || removed.includes(o)) continue;
      if (nowMs - new Date(o.createdAt).getTime() > LIMITS.staleTtlMs) drop(o);
    }

    // 3) Teto do quadro: saem os mais antigos (entregues primeiro); nunca o mais novo
    let board = this.orders.filter((o) => o.status !== "cancelado" && !removed.includes(o));
    if (board.length > LIMITS.boardMax) {
      const newestId = Math.max(...board.map((o) => o.id));
      const candidates = board
        .filter((o) => o.id !== newestId)
        .sort((a, b) => {
          const rank = (s: OrderStatus) => (s === "entregue" ? 0 : 1);
          return rank(a.status) - rank(b.status) || new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        });
      for (const o of candidates) {
        if (board.length <= LIMITS.boardMax) break;
        drop(o);
        board = board.filter((b) => b !== o);
      }
    }

    // 4) Cancelados: guarda só os 10 mais recentes no histórico interno
    const cancelled = this.orders
      .filter((o) => o.status === "cancelado")
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    for (const o of cancelled.slice(LIMITS.cancelledKeep)) drop(o);

    if (!removed.length) return { removed, event: null };
    const removedSet = new Set(removed);
    this.orders = this.orders.filter((o) => !removedSet.has(o));
    const event = this.pushEvent({
      at: this.now().toISOString(),
      kind: "system",
      text:
        removed.length === 1
          ? `Limpeza automática: pedido #${removed[0].id} saiu do quadro`
          : `Limpeza automática: ${removed.length} pedidos antigos saíram do quadro`,
    });
    return { removed, event };
  }

  // ------------------------------------------------------------ internos

  private pushEvent(e: FeedEvent): FeedEvent {
    this.events.unshift(e);
    if (this.events.length > MAX_EVENTS) this.events.length = MAX_EVENTS;
    return e;
  }

  /** Insere pedido já "andado" no pipeline, com histórico retroativo (seed). */
  private insertWalked(
    spec: { itemIds: [string, number][]; origin: OrderOrigin; customer: string },
    path: { status: OrderStatus; minutesAgo: number; reason?: string }[],
  ): void {
    const nowMs = this.now().getTime();
    const lines: OrderLine[] = spec.itemIds.map(([itemId, qty]) => {
      const item = menuById.get(itemId);
      if (!item) throw new Error(`seed: item desconhecido ${itemId}`);
      return { itemId, name: item.name, qty, unitPriceCents: item.priceCents };
    });
    const createdAt = new Date(nowMs - path[0].minutesAgo * 60_000);
    const order: Order = {
      id: this.nextId++,
      lines,
      totalCents: lines.reduce((s, l) => s + l.qty * l.unitPriceCents, 0),
      status: path[path.length - 1].status,
      origin: spec.origin,
      customer: spec.customer,
      createdAt: createdAt.toISOString(),
      history: path.map((p) => ({
        status: p.status,
        at: new Date(nowMs - p.minutesAgo * 60_000).toISOString(),
        reason: p.reason,
      })),
    };
    this.orders.push(order);
  }

  private seed(): void {
    const W = (
      itemIds: [string, number][],
      origin: OrderOrigin,
      customer: string,
      path: { status: OrderStatus; minutesAgo: number; reason?: string }[],
    ) => this.insertWalked({ itemIds, origin, customer }, path);

    // Entregues (alimentam o tempo médio de preparo: 8, 7 e 8 min)
    W([["forja-classico", 1], ["batata-rustica", 1], ["refri-lata", 1]], "app", "Ana",
      [{ status: "novo", minutesAgo: 35 }, { status: "preparo", minutesAgo: 33 }, { status: "saiu", minutesAgo: 25 }, { status: "entregue", minutesAgo: 18 }]);
    W([["smash-duplo", 1], ["cheddar-extra", 1], ["milkshake", 1]], "whatsapp", "Bruno",
      [{ status: "novo", minutesAgo: 28 }, { status: "preparo", minutesAgo: 26 }, { status: "saiu", minutesAgo: 18 }, { status: "entregue", minutesAgo: 11 }]);
    W([["bacon-brasa", 1], ["onion-porcao", 1], ["refri-lata", 2]], "balcao", "Mesa 07",
      [{ status: "novo", minutesAgo: 24 }, { status: "preparo", minutesAgo: 22 }, { status: "saiu", minutesAgo: 15 }, { status: "entregue", minutesAgo: 8 }]);
    // Saiu para entrega
    W([["frango-crocante", 1], ["batata-rustica", 1], ["agua", 1]], "app", "Carla",
      [{ status: "novo", minutesAgo: 16 }, { status: "preparo", minutesAgo: 14 }, { status: "saiu", minutesAgo: 6 }]);
    W([["forja-classico", 2], ["bacon-extra", 1], ["refri-lata", 2]], "whatsapp", "Diego",
      [{ status: "novo", minutesAgo: 12 }, { status: "preparo", minutesAgo: 10 }, { status: "saiu", minutesAgo: 3 }]);
    // Em preparo — um deles há 14 min (dispara o alerta visual de >12 min)
    W([["bacon-brasa", 1], ["ovo-caipira", 1], ["onion-porcao", 1], ["milkshake", 1]], "app", "Elisa",
      [{ status: "novo", minutesAgo: 20 }, { status: "preparo", minutesAgo: 14 }]);
    W([["smash-duplo", 1], ["batata-rustica", 1], ["refri-lata", 1]], "balcao", "Mesa 03",
      [{ status: "novo", minutesAgo: 7 }, { status: "preparo", minutesAgo: 5 }]);
    W([["forja-classico", 1], ["picles-extra", 1], ["agua", 1]], "whatsapp", "Fábio",
      [{ status: "novo", minutesAgo: 4 }, { status: "preparo", minutesAgo: 2 }]);
    // Novos aguardando
    W([["frango-crocante", 1], ["molho-extra", 1], ["refri-lata", 1]], "app", "Gabi",
      [{ status: "novo", minutesAgo: 3 }]);
    W([["smash-duplo", 2], ["batata-rustica", 2], ["refri-lata", 2]], "whatsapp", "Hugo",
      [{ status: "novo", minutesAgo: 2 }]);
    W([["bacon-brasa", 1], ["cheddar-extra", 1]], "balcao", "Mesa 05",
      [{ status: "novo", minutesAgo: 1 }]);
    // Cancelado (sai do pipeline, fica no histórico/feed)
    W([["forja-classico", 1]], "app", "Igor",
      [{ status: "novo", minutesAgo: 10 }, { status: "cancelado", minutesAgo: 9, reason: "Cliente desistiu" }]);

    // Feed inicial coerente com o seed (mais recente primeiro)
    const seedEvents: [number, FeedEvent["kind"], string][] = [
      [1, "created", `Pedido #${this.nextId - 2} entrou (balcão · Mesa 05)`],
      [2, "created", `Pedido #${this.nextId - 3} entrou (WhatsApp · Hugo)`],
      [3, "advanced", `Pedido #${this.nextId - 5} saiu para entrega`],
      [6, "advanced", `Pedido #${this.nextId - 9} saiu para entrega`],
      [9, "cancelled", `Pedido #${this.nextId - 1} cancelado: Cliente desistiu`],
    ];
    const nowMs = this.now().getTime();
    for (const [min, kind, text] of seedEvents) {
      this.events.push({
        at: new Date(nowMs - min * 60_000).toISOString(),
        kind,
        text,
      });
    }
    this.events.sort((a, b) => b.at.localeCompare(a.at));
  }
}

export function originLabel(origin: OrderOrigin): string {
  return { app: "app", whatsapp: "WhatsApp", balcao: "balcão", simulador: "simulador" }[origin];
}
