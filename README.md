# 🎮 Missões do Guto

O tablet fica **bloqueado** na tela de missões. Quando a criança cumpre todas as missões do dia,
ele **libera sozinho**. Você cadastra e acompanha as missões pelo **celular**, num painel web.

```
 Celular (pais)                 Servidor                    Tablet (criança)
 painel web  ──────────────►  /api  (Node.js)  ◄──────────  app "Missões" (Android)
 cria missões, aprova,         guarda missões e           é o launcher do tablet:
 bloqueia/libera               decide se libera           bloqueado → missões
                                                          liberado  → apps permitidos
```

| Pasta | O que é |
|---|---|
| `server/` | Servidor Node.js sem dependências + painel dos pais (`/`) + tela da criança (`/kid`) |
| `android/` | App Android (Kotlin) que funciona como tela de bloqueio/launcher |

## Como funciona

- **Todo dia** as missões recomeçam (padrão: às 04:00, configurável).
- Cada missão pode valer só em alguns **dias da semana** (ex.: "Lição de casa" só seg–sex).
- A criança toca na missão e confirma "Sim! ✅". Ganha uma estrela.
- **Aprovação dos pais** (opcional): a missão fica "⏳ esperando" até você aprovar no celular.
- Com todas as estrelas, o tablet mostra os **apps que você permitiu**.
- No painel você pode **🔓 Liberar hoje** ou **🔒 Bloquear hoje** na hora, independente das missões.
  No dia seguinte volta para o modo automático.
- **Tempo de tela**: ao cumprir as missões o tablet libera por X minutos (padrão 60; 0 = sem limite).
  Um relógio ⏱ mostra quanto falta. Quando acaba, o tablet volta para a tela de bloqueio.
- **Jogo para ganhar tempo**: com o tempo esgotado aparece "⏰ Acabou o tempo! 🎮 Jogar e ganhar tempo".
  Acertando N perguntas (padrão 5) ganha +15 minutos. Você define o máximo de rodadas por dia (padrão 4).
  - **Matemática**: contas com +, −, ×, ÷ (você escolhe as operações e o maior número), teclado numérico grande.
  - **Ditado**: o tablet **fala** a palavra (voz do Android em português) e a criança digita num teclado na tela.
    Você cadastra as palavras; dá para exigir ou não os acentos.
  - As respostas são conferidas pelo servidor (a resposta das contas não vai para o tablet).
- **Missão do tipo "🎮 Desafio"**: só fica cumprida quando a criança acerta as perguntas do jogo (não dá para só marcar).
- No painel: tempo restante, botões **−15 / +15 / +30 min**, e o resumo do jogo de hoje (acertos e erros).
- Atualiza em tempo real (o tablet recebe as mudanças em segundos).
- Sem internet: o tablet continua bloqueado; se estava liberado, volta a bloquear quando o tempo acabar ou o dia virar.

## 1. Subir o servidor

Precisa de duas senhas (variáveis de ambiente):

- `PARENT_PIN` — PIN do painel dos pais (use algo difícil de adivinhar).
- `DEVICE_KEY` — chave longa que só o tablet conhece. Gere com `openssl rand -hex 16`.

Opcional: `TZ_APP` (fuso, padrão `America/Sao_Paulo`), `PORT` (padrão 3000), `DATA_DIR` (padrão `/data` no Docker).

**Coolify / Docker** (recomendado): crie um recurso a partir deste repositório usando o
`server/Dockerfile` (base directory `/server`), porta `3000`, defina as duas variáveis
e um volume persistente em `/data`. Coloque um domínio com HTTPS.

**Docker Compose:**
```bash
cd server
PARENT_PIN=minha-senha DEVICE_KEY=$(openssl rand -hex 16) docker compose up -d
```

**Sem Docker:** `cd server && PARENT_PIN=... DEVICE_KEY=... node server.js` (Node 18+).

Testes: `cd server && npm test`.

## 2. Painel dos pais (celular)

Abra o endereço do servidor no celular, digite o PIN e use
**Compartilhar → Adicionar à Tela de Início** para ficar como um app.

## 3. Instalar no tablet (Android)

1. Baixe o APK: aba **Actions** do GitHub → execução "APK do tablet" → artefato `missoes-tablet-apk`
   (ou compile: `cd android && gradle assembleRelease`).
2. Instale no tablet (permita "instalar apps desconhecidos").
3. Abra o app **Missões** e preencha: endereço do servidor, `DEVICE_KEY` e um **PIN local**
   (é o que você vai usar para sair do bloqueio no próprio tablet). Toque em **Testar conexão** e **Salvar**.
4. Escolha quais apps a criança pode usar quando liberado (Configurações do Android e Play Store
   vêm desmarcados por padrão).

### Bloqueio total (recomendado): modo administrador

Sem isso o app funciona como launcher e volta para a frente sozinho, mas uma criança esperta ainda
consegue escapar (ex.: pela barra de notificações). Com o **Device Owner** o bloqueio é de verdade:
somem os botões Home/Recentes, a barra de notificações, não dá para trocar de launcher nem desinstalar.

Faça uma vez, com o tablet ligado a um computador:

1. No tablet: Configurações → Sobre → toque 7× em "Número da versão" → em Opções do desenvolvedor ligue **Depuração USB**.
2. **Remova temporariamente as contas** (Google, Samsung…) em Configurações → Contas.
   O Android não deixa ativar o Device Owner com contas cadastradas. Depois você adiciona de novo.
3. No computador (com [platform-tools](https://developer.android.com/tools/releases/platform-tools)):
   ```bash
   adb shell dpm set-device-owner com.missoes.guto/.AdminReceiver
   ```
   Deve aparecer `Success: Device owner set to package ...`.
4. Adicione as contas de volta e abra o app Missões.

### Saída dos pais no tablet

**Segure o canto superior esquerdo** da tela por ~1 segundo → digite o PIN local →
abre a configuração (dá para mudar apps permitidos, servidor etc.).

### Desinstalar

Entre na configuração pelo canto secreto → **Remover modo administrador** → desinstale normalmente.

### Atualizações

Para instalar uma versão nova por cima, o APK precisa ter **a mesma assinatura**. Para ter uma assinatura fixa nos builds do GitHub:

```bash
keytool -genkeypair -keystore missoes.keystore -storepass android -keypass android \
  -alias androiddebugkey -keyalg RSA -validity 10000 -dname "CN=Missoes"
base64 -w0 missoes.keystore   # copie o resultado
```

Crie o segredo `ANDROID_KEYSTORE_BASE64` em Settings → Secrets → Actions do repositório e guarde o arquivo em local seguro.

## iPad?

O iOS não permite que um app bloqueie o aparelho. No iPad dá para chegar perto com
**Acesso Guiado** (Ajustes → Acessibilidade) deixando a página `/kid?key=...` aberta,
mas a liberação teria que ser manual. Este projeto é pensado para tablets Android.

## API (resumo)

Autenticação por cabeçalho: `x-device-key` (tablet) ou `x-parent-pin` (pais).

| Método | Rota | Quem |
|---|---|---|
| GET | `/api/state` | tablet/pais — missões de hoje e se está bloqueado |
| GET | `/api/events` | tablet/pais — tempo real (SSE) |
| POST | `/api/tasks/:id/done` · `/undo` | tablet/pais |
| GET | `/api/admin/config` | pais |
| POST/PUT/DELETE | `/api/admin/tasks[/:id]` | pais |
| POST | `/api/admin/tasks/:id/approve` · `/reject` | pais |
| POST | `/api/admin/override` `{mode: auto\|locked\|unlocked}` | pais |
| POST | `/api/quiz/start` `{purpose: time\|task, taskId}` · `/api/quiz/answer` · `/api/quiz/quit` | tablet |
| POST | `/api/admin/add-time` `{minutes}` | pais |
| POST | `/api/admin/reorder`, `/api/admin/reset-day` | pais |
| PUT | `/api/admin/settings` | pais |
