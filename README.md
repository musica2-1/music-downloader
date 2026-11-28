# Auto Music Downloader (extensão Firefox)

Pega um arquivo `.txt` com vários nomes (um por linha) e automatiza, para cada nome:

1. Preenche o campo de busca e clica em **Buscar**
2. Clica no primeiro botão **Descargar** dos resultados
3. Na página `/download`, clica na opção **FLAC**
4. Fica verificando até aparecer o ícone de conclusão (circle-check-big)
5. Espera **10 segundos** e clica em **Seguir descargando**
6. Repete tudo com o próximo nome da lista

## Instalação (add-on temporário)

1. Abra `about:debugging#/runtime/this-firefox` no Firefox
2. Clique em **Carregar add-on temporário...**
3. Selecione o arquivo `manifest.json` desta pasta
4. O ícone aparece na barra de ferramentas

> Add-ons temporários são removidos quando o Firefox fecha — nesse caso é só carregar de novo.
> Para uso permanente, publique como "unlisted" em addons.mozilla.org (assinatura gratuita) e instale o `.xpi`.

## Uso

1. Abra o site de downloads **na página de busca** (a que tem o campo `Buscar artista, canción...`)
2. Clique no ícone da extensão
3. Importe o `.txt` de uma das duas formas:
   - **Clique em "Escolher arquivo .txt"** — abre a página de importação numa aba (o Firefox fecha o popup quando a janela nativa de arquivos abre, então a leitura do .txt acontece nessa aba; depois é só fechá-la)
   - **Arraste o arquivo direto no popup** — também funciona, sem abrir aba
4. Volte para a aba do site e clique em **Iniciar**
5. Um painel no canto inferior direito mostra o progresso e tem um botão **Parar**

A extensão só age no domínio da aba onde você clicou em Iniciar (guarda o host e a URL de busca), e só uma aba pilota a execução — abrir o site em outra aba não atrapalha.

## Formato do .txt

Uma linha por nome, nada mais:

```
Artista X - Música 1
Artista Y - Música 2
```

Linhas vazias são ignoradas. No fim, o popup mostra a contagem de sucessos e a lista de falhas (nomes que deram timeout em alguma etapa — dá pra rodar de novo só com eles).

## Como ele se adapta à página

Os elementos são encontrados por texto/classes (em espanhol), não por ID:

| Elemento | Como é encontrado |
|---|---|
| Campo de busca | `input` com placeholder contendo "Buscar/artista/canción" |
| Botão Buscar | `button[data-hw="buscar"]` ou botão com texto "Buscar" |
| Descargar | `a.btn-download` ou primeiro link/botão com texto "Descargar" |
| Opção FLAC | botão com texto "FLAC" (prefere "Lossless"/"Recomendado") |
| Conclusão | `svg.lucide-circle-check-big` visível |
| Seguir descargando | botão com texto "Seguir descargando" |

Se o site mudar, é só ajustar essas funções no topo de `content.js`.

## Ajustes de tempo

Constantes no topo de `content.js`:

- `COOLDOWN_MS` — espera após a conclusão (padrão: 10000 = 10s)
- `RESULTS_TIMEOUT_MS` / `FLAC_TIMEOUT_MS` / `COMPLETE_TIMEOUT_MS` — timeouts de cada etapa
- `SETTLE_MS` — pausa antes de começar o próximo nome

## Estrutura

- `manifest.json` — MV3, com ID fixo do add-on
- `content.js` — máquina de estados que sobrevive às navegações (o estado fica em `storage.local`)
- `popup.html` / `popup.js` — importação (via aba ou arrastando), iniciar/parar, progresso
- `import.html` / `import.js` — página de importação do .txt, aberta em aba
- `icons/icon.svg` — ícone
