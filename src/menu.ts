// Cardápio da Forja Burger (marca fictícia) — preços de demonstração,
// coerentes com o site-modelo Forja Burger do portfólio (projeto 07).
// Valores em centavos para não ter erro de ponto flutuante.

export type Category = "burger" | "adicional" | "acompanhamento" | "bebida";

export interface MenuItem {
  id: string;
  name: string;
  category: Category;
  priceCents: number;
}

export const MENU: MenuItem[] = [
  // Burgers
  { id: "forja-classico", name: "Forja Clássico", category: "burger", priceCents: 3200 },
  { id: "smash-duplo", name: "Smash Duplo", category: "burger", priceCents: 3800 },
  { id: "bacon-brasa", name: "Bacon Brasa", category: "burger", priceCents: 4200 },
  { id: "frango-crocante", name: "Frango Crocante", category: "burger", priceCents: 3400 },
  // Adicionais (vão dentro do burger)
  { id: "bacon-extra", name: "Bacon extra", category: "adicional", priceCents: 600 },
  { id: "cheddar-extra", name: "Cheddar extra", category: "adicional", priceCents: 500 },
  { id: "onion-no-burger", name: "Onion rings no burger", category: "adicional", priceCents: 700 },
  { id: "ovo-caipira", name: "Ovo caipira", category: "adicional", priceCents: 400 },
  { id: "picles-extra", name: "Picles extra", category: "adicional", priceCents: 300 },
  { id: "molho-extra", name: "Molho da casa extra", category: "adicional", priceCents: 300 },
  // Acompanhamentos
  { id: "batata-rustica", name: "Batata rústica", category: "acompanhamento", priceCents: 1400 },
  { id: "onion-porcao", name: "Onion rings (porção)", category: "acompanhamento", priceCents: 1600 },
  // Bebidas
  { id: "refri-lata", name: "Refrigerante lata", category: "bebida", priceCents: 700 },
  { id: "milkshake", name: "Milkshake", category: "bebida", priceCents: 1800 },
  { id: "agua", name: "Água mineral", category: "bebida", priceCents: 500 },
];

export const menuById = new Map(MENU.map((m) => [m.id, m]));

export function formatBRL(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
