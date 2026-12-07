# ReqDock — Guia de Identidade Visual (Brand Guidelines)

Documento oficial de marca, ativos visuais e regras de aplicação do **ReqDock** — cliente de API 100% Local-First.

---

## 1. Conceito da Marca

O símbolo do **ReqDock** combina dois elementos geométricos em encaixe paralelo:

- **Chevron (`>`) em Ciano Elétrico**: representa o disparo rápido de requisições (`GET`, `POST`, `gRPC`, `SQL`) e a ergonomia de terminal/CLI.
- **Doca (`D`) em Azul Cobalto**: representa o porto local seguro na máquina do desenvolvedor — zero nuvem obrigatória, dados sob controle total (`.reqdock`).

**Personalidade**: técnico, direto, rápido, confiável e sem bloatware.

---

## 2. Inventário de Ativos

### Vetoriais (`assets/brand/`)
- `assets/brand/reqdock-icon.svg` — Ícone principal em squircle escuro (app desktop, avatar GitHub/npm, favicon SVG).
- `assets/brand/reqdock-mark.svg` — Apenas o símbolo vazado em cores primárias (para fundos escuros).
- `assets/brand/reqdock-mark-light.svg` — Símbolo vazado com contraste reforçado (para fundos claros).
- `assets/brand/reqdock-mark-mono-white.svg` — Monocromático branco (badges, system tray escuro, sobreposição em fotos).
- `assets/brand/reqdock-mark-mono-dark.svg` — Monocromático slate escuro (impressão, documentos, system tray claro).
- `assets/brand/reqdock-logo-horizontal-dark.svg` — Lockup completo (ícone + wordmark + tagline) para fundos escuros.
- `assets/brand/reqdock-logo-horizontal-light.svg` — Lockup completo para fundos claros.
- `assets/brand/reqdock-social-banner.svg` — Banner Open Graph / GitHub Social Preview (`1280×640`).
- `assets/brand/reqdock.ico` — Ícone Windows multi-resolução (`16`, `32`, `48`, `256`).

### Rasters (`assets/brand/png/`)
- Ícones quadrados: `reqdock-icon-{16,32,48,64,128,180,192,256,512,1024}.png`
- Lockups 2×: `reqdock-logo-horizontal-dark.png`, `reqdock-logo-horizontal-light.png` (`1280×320`)
- Social Preview: `reqdock-social-banner.png` (`1280×640`)

### Aplicação Electron (`renderer/`)
- `renderer/logo-reqdock.svg` — Logo na topbar e favicon SVG.
- `renderer/android-chrome-512x512.png` — Ícone principal da janela (`main/window.js`) e `electron-builder`.
- `renderer/android-chrome-192x192.png`, `renderer/apple-touch-icon.png`, `renderer/favicon-32x32.png`, `renderer/favicon-16x16.png`, `renderer/reqdock.ico`.

---

## 3. Paleta de Cores

### Cores da Marca

| Token | Uso | HEX | RGB |
| --- | --- | --- | --- |
| `--rd-cyan-400` | Chevron (Request), destaque primário em dark mode | `#22D3EE` | `34, 211, 238` |
| `--rd-cyan-500` | Base do gradiente do Chevron / links em light mode | `#06B6D4` | `6, 182, 212` |
| `--rd-cyan-600` | Contraste AA em fundos claros | `#0891B2` | `8, 145, 178` |
| `--rd-blue-500` | Doca (`D`), ações primárias e foco | `#3B82F6` | `59, 130, 246` |
| `--rd-blue-600` | Base do gradiente da Doca / palavra `Dock` em light mode | `#2563EB` | `37, 99, 235` |
| `--rd-blue-700` | Hover de botão primário e contraste alto em light mode | `#1D4ED8` | `29, 78, 216` |

### Superfícies e Neutros

| Token | Uso | HEX |
| --- | --- | --- |
| `--rd-bg-deep` | Fundo profundo do ícone e dark shell | `#0B1120` |
| `--rd-bg-slate` | Superfície principal dark (`canvas`) | `#0F172A` |
| `--rd-bg-elevated` | Cards, painéis e modais dark | `#131D35` |
| `--rd-border-dark` | Bordas sutis em dark mode | `#1E293B` |
| `--rd-text-primary-dark` | Texto principal em dark mode | `#F8FAFC` |
| `--rd-text-muted-dark` | Texto secundário / legendas | `#94A3B8` |
| `--rd-bg-light` | Superfície principal light | `#F8FAFC` |
| `--rd-border-light` | Bordas sutis em light mode | `#E2E8F0` |
| `--rd-text-muted-light` | Texto secundário em light mode | `#475569` |

### Cores Semânticas de Métodos HTTP (UI do Produto)

| Método / Status | Cor recomendada | HEX |
| --- | --- | --- |
| `GET` / `2xx` | Emerald | `#10B981` |
| `POST` | Cyan / Brand | `#22D3EE` |
| `PUT` / `PATCH` / `3xx` | Amber | `#F59E0B` |
| `DELETE` / `4xx` / `5xx` | Rose | `#F43F5E` |
| `gRPC` | Cobalt | `#60A5FA` |
| `SQL` | Sky | `#38BDF8` |

---

## 4. Tipografia

- **UI e Wordmark**: `Inter` (fallbacks: `'Segoe UI'`, `system-ui`, `-apple-system`, `sans-serif`).
  - No wordmark: peso **ExtraBold (800)**, `letter-spacing: -0.025em`, grafia oficial **ReqDock** (PascalCase: `Req` em neutro principal + `Dock` em `#22D3EE` no escuro ou `#2563EB` no claro).
  - Na tagline: peso **Medium (500)**, `100% Local-First API Client`.
- **Código, URLs, Payloads e CLI**: `JetBrains Mono` (fallbacks: `Consolas`, `'Fira Code'`, `monospace`).
  - No CLI e pacotes: sempre minúsculo (`reqdock`, `.reqdock`).

---

## 5. Regras de Aplicação do Logo

### Área de Proteção (Clearspace)
- Mantenha margem mínima livre ao redor do símbolo igual à **espessura de uma haste da doca** (aprox. `10%` da largura total do ícone, equivalente a `52px` no grid `512×512`).
- Nunca encoste texto, bordas de janela ou outros ícones diretamente no chevron ou na doca.

### Tamanhos Mínimos
- **Ícone em squircle (`reqdock-icon.svg`)**: mínimo `16×16 px` (favicon/tray).
- **Símbolo vazado (`reqdock-mark.svg`)**: mínimo `20×20 px`.
- **Lockup horizontal**: mínimo `160 px` de largura; abaixo disso, use apenas o ícone.

### O que NÃO fazer
- Não distorça a proporção `1:1` do ícone nem altere o ângulo paralelo entre o chevron (`>`) e a abertura da doca (`D`).
- Não inverta horizontalmente o símbolo (o chevron aponta sempre para a direita, entrando na doca).
- Não aplique sombras pesadas, contornos grossos externos ou gradientes arco-íris fora da paleta oficial.
- Não use `reqdock-mark.svg` (ciano claro) sobre fundo branco puro — use sempre `reqdock-mark-light.svg` ou `reqdock-icon.svg`.
- Não escreva `Reqdock`, `REQDOCK` ou `Req-Dock` em títulos oficiais de marca; use **ReqDock** em marca/UI e `reqdock` em código/CLI.
