# Forja ao Vivo — dashboard de pedidos em tempo real

Central de operação da **Forja Burger** (marca fictícia, projeto 07 do portfólio):
os pedidos chegam ao vivo e a equipe move cada um pelo pipeline
**Novo → Em preparo → Saiu para entrega → Entregue**, com todas as telas
abertas sincronizadas na hora, sem recarregar a página.

Projeto de portfólio para demonstrar **tempo real com WebSocket**.
Todos os dados são simulados e rotulados como demonstração na tela —
nenhum pedido, cliente ou valor é real.

## Como rodar

```bash
npm install
npm run build
npm start            # http://localhost:3000
```

Desenvolvimento (recarrega a cada mudança):

```bash
npm run dev
```

Variáveis de ambiente (ver `.env.example`):

| Variável    | Padrão | Efeito                                              |
|-------------|--------|-----------------------------------------------------|
| `PORT`      | `3000` | Porta do servidor                                   |
| `SIMULATOR` | `on`   | `off` desliga o gerador automático de pedidos       |

## Como testar em 2 telas (a demonstração de verdade)

1. Suba o servidor e abra `http://localhost:3000` no computador.
2. Abra o mesmo endereço no celular (mesma rede, usando o IP da máquina —
   ex.: `http://192.168.0.10:3000`).
3. No computador, clique em **Iniciar preparo** num pedido.
4. O card se move no celular **na hora**, sem recarregar — é o WebSocket
   sincronizando as duas telas. O contador "Telas conectadas" mostra 2.

## O que o painel mostra

- **KPIs ao vivo** — pedidos de hoje, faturamento, ticket médio, tempo
  médio de preparo e telas conectadas
- **Gráfico em canvas** — pedidos por minuto nos últimos 30 minutos
- **Pipeline em 4 colunas** — cards com itens, total e cronômetro por
  etapa; avançar por botão ou arrastando o card (desktop); cancelar com
  motivo (formulário inline)
- **Alerta visual** — pedido em preparo há mais de 12 min ganha destaque
  vermelho
- **Feed de eventos** — tudo que acontece, em ordem, em todas as telas
- **Gerador automático + equipe simulada** — um pedido novo a cada
  8–20s e avanços automáticos de pedidos parados (mais de 15s na
  etapa), para o quadro andar sozinho numa demonstração sem cliques
  (mais o botão **Simular pedido** para injetar na hora)
- **Pedido manual** — formulário (cliente, origem, itens do cardápio com
  quantidades e total ao vivo); o servidor remonta as linhas pelo
  cardápio dele (`GET /api/menu`) e ignora preço vindo do cliente
- **Modo TV** — telão da cozinha em tela cheia: fonte gigante, só
  pipeline/KPIs/pressão, pensado para a TV da parede
- **Sino de pedido novo** — toque WebAudio a cada pedido que entra
  (botão de som no cabeçalho; o navegador libera o áudio no 1º toque)
- **Pressão da cozinha** — pedidos em aberto viram um medidor único
  (tranquila → no ritmo → aquecida → sufoco)
- **Semáforo + barra de tempo por card** — a barrinha enche com o tempo
  na etapa (orçamentos: novo 8 min, preparo 12, saiu 20) e o card
  avermelha ao estourar
- **Card que voa** — ao avançar, o card se move animado até a nova
  coluna (FLIP); no celular, a tela segue o pedido até a aba da etapa
- **Resumo do turno** — painel com o fechamento do dia (pedidos,
  faturamento, ticket, preparo médio, cancelamentos, pico e pressão)
  pronto para copiar e colar no WhatsApp da equipe
- **Instalável (PWA)** — manifest + service worker: fixa na tela
  inicial e abre em tela cheia, como app (ícones vinho/dourado)
- **Modo TV tátil** — no telão, tocar num card avança a etapa dele
- **Reconexão automática** — se a conexão cai, o cliente reconecta com
  backoff e ressincroniza pelo snapshot

## Regras (quem valida é o servidor)

- Transições somente `novo → preparo → saiu → entregue`: sem pular etapa,
  sem voltar. O cliente só *pede*; a store decide.
- Cancelamento só a partir de `novo` ou `preparo`, sempre com motivo.
  Pedido cancelado sai do pipeline e fica no histórico/feed.
- **Faturamento** = soma dos pedidos não cancelados do dia (entregues +
  em andamento). **Ticket médio** = faturamento ÷ pedidos válidos.
  **Tempo médio de preparo** = média, nos entregues, entre entrar em
  preparo e sair para entrega.
- Estado em memória (v1): reiniciar o servidor zera tudo e recarrega o
  seed de demonstração (12 pedidos espalhados pelo pipeline).
- **Limite do quadro** (o quadro não cresce sem fim): pedido entregue
  sai 10 min após a entrega (ficam só os 8 entregues mais recentes);
  qualquer pedido some com 45 min de vida; o quadro visível tem no
  máximo 36 pedidos (saem os mais antigos, nunca o mais novo). A
  limpeza roda a cada ação e a cada 30s, avisa as telas com
  `order_removed` e aparece no feed. Os KPIs do dia são contadores
  cumulativos: limpar o quadro não derruba pedidos/faturamento do dia.
- No celular (≤760px), o pipeline vira **abas de etapa** (Novo ·
  Preparo · Saiu · Entregue, com contadores): uma etapa por vez em
  largura cheia, troca por toque na aba ou deslize sobre o quadro, e
  ponto pulsante na aba que recebeu novidade.

## Stack

- **Node.js + TypeScript + Fastify** (mesmo padrão do projeto-irmão Atende IA)
- **WebSocket** com a biblioteca `ws` (snapshot ao conectar + broadcast de
  eventos `order_created` / `order_updated` / `kpis` / `event` / `presence`)
- **Cliente web autossuficiente**: um único `public/index.html` com
  HTML/CSS/JS puros — sem CDN, sem fontes externas, gráfico em canvas puro
- **Testes** com `node --test`: regras do pipeline/KPIs e integração WS
  com 2 clientes reais contra o servidor

## Estrutura

```
src/menu.ts     cardápio da Forja (preços de demonstração, em centavos)
src/orders.ts   store em memória: pipeline, transições, KPIs, seed, gerador
src/server.ts   Fastify + WebSocket + simulador + rotas HTTP
public/index.html  o painel (arquivo único)
test/           orders.test.ts (regras) · ws.test.ts (integração WS)
```

## Testes

```bash
npm test
```
