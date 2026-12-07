<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/png/reqdock-logo-horizontal-dark.png">
    <img alt="ReqDock" src="assets/brand/png/reqdock-logo-horizontal-light.png" width="320">
  </picture>
</p>

# ReqDock

Cliente de APIs que roda só no seu computador. Tem app desktop (Electron), versão web e linha de comando. Nada vai para a nuvem: os dados ficam em `./data/` e só saem quando você envia uma request.

- **App:** `npm start`
- **Web:** `npm run web` (`http://127.0.0.1:3456`)
- **CLI:** `npx @reqdock/reqdock run <arquivo.reqdock|pasta>` ou `node cli.js run <arquivo.reqdock|pasta>`

---

## 1. Como abrir

```powershell
npm.cmd install
npm.cmd start        # app desktop
npm.cmd run web      # versão no navegador: http://127.0.0.1:3456
```

---

## 2. Primeiros passos

1. Clique em **+** para abrir uma aba.
2. Escolha o método, cole a URL e clique em **Enviar** (`Ctrl + Enter`).
3. Salve com `Ctrl + S`. A request vai para uma Collection na barra lateral.

Dicas:
- Colou um `curl` na URL? O app converte sozinho.
- Para trazer coisas de fora, use **Workspace → Importar** ou arraste o arquivo para a janela. Aceita `.reqdock`, Postman, Bruno, OpenAPI e cURL. Arquivos `.ovo` de versões antigas também abrem.

---

## 3. Atalhos

| Atalho | Faz |
| :--- | :--- |
| `Ctrl + Enter` | Enviar |
| `Ctrl + S` | Salvar |
| `Ctrl + K` | Buscar requests e comandos |
| `Ctrl + T` / `Ctrl + W` | Abrir / fechar aba |
| `Ctrl + Espaço` | Listar variáveis |
| `Ctrl + /` | Ver todos os atalhos (dá para trocar em **Config**) |
| `Ctrl + / - / 0` | Zoom |

---

## 4. Profiles (ambientes)

- Um Profile guarda as variáveis de um ambiente: *Local*, *Staging*, *Produção*. Sempre há um ativo, escolhido no topo.
- O lápis ao lado do seletor abre a edição: variáveis, cor do contorno, banco de dados e túnel SSH.
- **Trava:** pede confirmação antes de `POST`, `PUT`, `PATCH` e `DELETE`.
- **Produção:** mostra faixa vermelha e sempre pede confirmação antes de enviar.
- **Profile Doctor** (aba Profiles): mostra variáveis faltando, sobrando ou com JWT vencido em cada Profile.
- **Comparar A/B:** envia a mesma request em dois Profiles e mostra a diferença.

---

## 5. Variáveis

Escreva `{{nome}}` em qualquer campo. Prioridade: arquivo de dados do Runner, depois Profile, depois Collection.

| Exemplo | Faz |
| :--- | :--- |
| `{{$uuid}}`, `{{$timestamp}}`, `{{$isoDate}}` | Valor novo a cada envio |
| `{{$randomCPF}}`, `{{$randomCNPJ}}`, `{{$randomCEP}}` | Documentos brasileiros válidos (também celular, PIX, boleto, cartão, placa) |
| `{{@Login.json.token}}` | Usa um campo da última resposta da request *Login* |
| `{{vault.chave}}` | Lê um segredo do Cofre. O valor nunca aparece na tela |

Variáveis marcadas como **Secret** aparecem como `••••` e saem vazias nos exports.

---

## 6. Autenticação

Aba **Authorization**: Bearer, Basic, API Key, OAuth 2.0 (Client Credentials, Password e PKCE), AWS SigV4 e Digest.

- A request pode **herdar** a autenticação da Collection.
- Tokens JWT são decodificados ali mesmo. **Editar / Forjar JWT** abre o JWT Studio para mudar claims e assinar.
- OAuth PKCE só funciona no app desktop.

---

## 7. Testar a resposta

- **Assertions:** confere status, headers, campos do JSON, tempo e tamanho. Há botões para gerar várias de uma vez e para criar um limite de tempo e tamanho (**SLA Budget**).
- **Captures:** guarda um valor da resposta numa variável.
- **Scripts:** código antes e depois do envio, com a API `pm.*`.
- **Database (SQL):** roda SQL antes e depois da request, usando o banco do Profile (PostgreSQL, MySQL/MariaDB ou SQLite). Se a request mudou o banco, dá para voltar ao estado anterior (bloqueado em Produção).
- **Cenários:** a mesma request com vários conjuntos de dados.
- **Contrato:** se o formato da resposta mudar, o app avisa. Você pode aceitar o novo formato ou mandar para o Bug Report.

---

## 8. Ver a resposta

- Formatos: Pretty, Raw, tabela (com exportação CSV), árvore JSON, imagem, PDF e HTML.
- Busca no corpo, copiar, baixar.
- Tempo detalhado (DNS, conexão, TLS, primeiro byte, download).
- **Gerar:** tipos (TypeScript, Zod, Python, Java, Go), JSON Schema e rota no Mock.
- **Paginar Tudo:** segue as páginas da API e junta os resultados.
- **Reportar Bug:** gera um pacote sem segredos (Markdown, HTML ou `.reqdock`).

---

## 9. Onde fica cada coisa

| Menu | Tem |
| :--- | :--- |
| **Workspace** | Importar, documentação da API, sincronizar com pasta, Git |
| **Ferramentas** | Mock Server, Cofre, Captura por proxy, Flow Canvas, WebSocket, SSE, Dev Toolbox, Geradores, Comparar Profiles, CORS, OpenAPI Sync, Bulk Massa |
| **Mais ações** (na request) | Comparar A/B, teste de carga, race condition, auditoria de segurança, GraphQL |
| **Config** | Tema, layout, proxy, certificados (mTLS), cookies, backup |
| **Barra de status** | Modo Offline (responde com respostas já gravadas) e zoom |

O que cada ferramenta faz:

- **Mock Server:** sobe uma API falsa com os exemplos da Collection.
- **Cofre:** guarda segredos criptografados com uma senha mestra.
- **Captura:** proxy local que grava o tráfego como requests.
- **Flow Canvas:** monta um fluxo de várias requests com condições, desenhando na tela.
- **Teste de carga:** muitas requests ao mesmo tempo, com tempos p50/p95/p99.
- **Race condition:** dispara várias cópias no mesmo instante para achar falhas de concorrência.
- **Auditoria de segurança:** testa falhas comuns da OWASP API (sem auth, IDOR, mass assignment, injeção, headers).
- **Túnel SSH** (no Profile): acessa banco ou API atrás de um servidor SSH. Também pode usar uma instância EC2 como bastion: faça o login AWS pelo botão e informe o ID da instância (precisa do AWS CLI e do Session Manager plugin).
- **Git e sincronizar com pasta:** guardam a Collection como arquivos `.reqdock` para versionar.

---

## 10. Organizar

- Collections com pastas e subpastas. Arraste para mover.
- Selecione várias requests para mover, rodar ou apagar juntas.
- **Runner:** roda a Collection inteira, opcionalmente uma vez por linha de um `.csv` ou `.json`.
- Apagou sem querer? Está na **Lixeira**. Logo após apagar, o aviso também tem **Desfazer**.
- Abas e rascunhos voltam quando você reabre o app.

---

## 11. Exportar e backup

- Botão de exportar ao lado de **Salvar**: `.reqdock`, `.bru` ou código (cURL e outros).
- Exports `.reqdock` saem sem tokens, senhas e chaves.
- **Config → Dados:** backup completo (`.reqdock-backup`), com o cofre ainda criptografado.

---

## 12. Linha de comando (CI)

```powershell
node cli.js run ./minha-collection --report junit --output junit.xml
```

Sem instalar nada, pelo npm:

```powershell
npx @reqdock/reqdock run ./minha-collection
npx @reqdock/reqdock web      # abre a interface no navegador (dados em ./data)
```

`reqdock web` aceita `--port` (padrão 3456), `--data-dir` e `--no-open`. `reqdock app` abre o app desktop se o Electron estiver instalado.

| Opção | Faz |
| :--- | :--- |
| `--var KEY=VALUE` | Variável extra (repetível) |
| `--env-file <path>` | Lê variáveis de um `.env` |
| `--report json\|junit` | Formato do relatório |
| `--output <path>` | Salva o relatório |
| `--stop-on-failure` | Para na primeira falha |
| `--timeout <ms>` | Tempo máximo por request (padrão 30000) |
| `--data-dir <path>` | Pasta de dados |
| `--vault-password-env <VAR>` | Nome da variável de ambiente com a senha do cofre |

Opções para dados e relatório:

| Opção | Faz |
| :--- | :--- |
| `--data <arquivo>` | Roda uma vez por linha de um `.csv` ou `.json` |
| `--profile <nome>` | Usa as variáveis de um Profile |
| `--folder <nome>` | Roda só uma pasta (repetível) |
| `--report html` | Relatório em HTML (além de `json` e `junit`) |
| `--seed <valor>` | Repete os mesmos dados falsos |
| `--contract <arquivo>` | Valida as respostas contra um OpenAPI |

Sai com código `1` se alguma request falhar.

---

## 13. Segurança

- Mock, proxy e túneis só escutam em `127.0.0.1`.
- Segredos do Cofre usam AES-256-GCM. A senha mestra nunca é salva.
- Senhas do Git e do SSH ficam só no Cofre.
- **Só importe e execute Collections em que você confia.** Os scripts delas podem executar comandos no seu computador.
- Nos arquivos de sincronização, tokens digitados na herança de pasta ficam em branco. Para mantê-los, use `{{vault.nome}}`. A autenticação da própria Collection é gravada como foi digitada.

---

## 14. Limites

- OAuth PKCE só no app desktop (não na versão web).
- WebSocket e SSE não passam pelo proxy configurado no app.


---

## 15. Metas, exemplos, HAR e gRPC

- **Metas de desempenho:** na edição da Collection, defina tempo, TTFB e tamanho máximos. Valem para todas as requests dela. O teste de carga aceita uma meta de p95.
- **Exemplos:** salve respostas na request e veja na aba **Exemplos**. O Mock Server usa o exemplo marcado como padrão.
- **HAR:** importe um `.har` do navegador em **Workspace → Importar** (ou arraste o arquivo). Exporte o histórico pela aba de histórico. Tokens e cookies são removidos.
- **gRPC:** escolha **gRPC** ao lado da URL e use `grpc://host:porta` ou `grpcs://`. Informe o caminho do `.proto` (ou marque reflection), carregue os serviços, escolha o método e envie. Com streaming, as mensagens aparecem na aba gRPC. Para testar, use a origem `grpcStatus` (ex.: `== OK`). A linha de comando roda só chamadas unary.
- Limites do gRPC: certificado de cliente só em PEM sem senha; não usa o proxy configurado no app.


---

## 16. Massa de teste, ambientes e rede

- **Dados falsos brasileiros:** use `{{$randomChavePixEVP}}`, `{{$randomPIS}}`, `{{$dataBR}}` e outros. `{{$persona.nome}}`, `{{$persona.cpf}}` e `{{$persona.endereco.cidade}}` vêm da mesma pessoa dentro de uma request. Na linha de comando, `--seed <valor>` repete os mesmos dados.
- **Geradores:** crie os seus em **Ferramentas → Geradores**.
- **Bulk Massa:** gera de 1 a 100 mil linhas em CSV, JSON ou SQL, ou insere no banco do Profile. Informe o caminho completo do arquivo. A inserção é bloqueada em Profile de Produção.
- **Arquivo .env:** no Profile, use **Vincular .env**. Mudanças no arquivo são relidas e os valores não são salvos.
- **Pastas:** autenticação, headers e testes definidos na pasta valem para as requests dela.
- **Comparar Profiles:** envia a mesma request em dois Profiles e mostra as diferenças.
- **Filtro na resposta:** escreva algo como `.items[0].id` e transforme em teste ou captura.
- **Códigos na hora do envio:** `{{$totp(vault.chave)}}`, `{{$hmacSha256(vault.chave, request.body)}}`.
- **CORS:** o botão **CORS** simula a checagem do navegador.
- **OpenAPI:** **OpenAPI Sync** atualiza a Collection a partir do contrato sem apagar seus testes. Na linha de comando, `--contract api.yaml` valida as respostas.
- **DNS e certificado por Profile:** aponte um host para outro IP (`api.corp.internal -> 127.0.0.1:8443`) e informe os arquivos de mTLS.
- **Captura:** o proxy repassa o tráfego como recebeu. Não troca `{{vault.*}}`, não usa os cookies do app e não segue redirecionamentos.
- **WebSocket e SSE:** marque a opção de conexão pelo app para usar headers, certificado e DNS do Profile.
- **Captura HTTPS:** com o Cofre aberto, marque **HTTPS MITM**, liste os hosts e baixe o certificado da CA. Instale-o só na máquina de teste e remova depois: quem tiver a chave pode ler o tráfego de quem confia nela.

---

## Build e testes

### 1. Antes de começar

- **Node.js** 22 ou mais novo (testado com `v24.21.0`).
- O app usa **Electron 42**, instalado pelo `npm`.
- No Windows, se o PowerShell bloquear `npm`, use `npm.cmd` e `npx.cmd`.

```powershell
npm.cmd install
```

---

### 2. Rodar e testar

| Comando | Faz |
| :--- | :--- |
| `npm.cmd start` | Abre o app |
| `npm.cmd run web` | Versão web em `http://127.0.0.1:3456` (mude com `PORT`) |
| `npm.cmd test` | Testes unitários e de integração |
| `npm.cmd run test:unit` | Só unitários |
| `npm.cmd run test:integration` | Só integração |
| `npm.cmd run test:e2e` | Testes de interface (Playwright) |
| `npm.cmd run test:coverage` | Testes com cobertura |

Os testes E2E não rodam com `ELECTRON_RUN_AS_NODE` definida.

---

### 3. Gerar o instalador

#### Windows

```powershell
npm.cmd run dist
```

Sai em `dist/`:
- `ReqDock Setup <versão>.exe`: instalador
- `ReqDock <versão>.exe`: versão portátil (cria `./data/` ao lado do `.exe`)
- `win-unpacked/`: pasta sem instalar

#### Linux e macOS

```bash
npx electron-builder --linux   # AppImage e .deb
npx electron-builder --mac     # .dmg
```

---

### 4. Pasta de dados

O app guarda tudo em `./data/`, ao lado do executável:

`collections.json`, `profiles.json`, `settings.json`, `cookies.json`, `sessions.json`, `history.json`, `trash.json` e, se usar o cofre, `vault.enc.json`.

Para usar outra pasta (testes, vários usuários):

```powershell
$env:REQDOCK_DATA_DIR = "C:\caminho\data"
npm.cmd start
```
