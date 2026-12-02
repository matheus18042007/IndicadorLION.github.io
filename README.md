# Indicador LION (TV)

Dashboard de produção para TVs. A TV só exibe; tudo é controlado pelo PCP (menu TVs).
Contrato com o Supabase: `CONTRATO.md`. Site estático, sem dependências.

## Publicar no GitHub Pages
1. Crie um repositório e envie os arquivos do site: `index.html`, `app.js`, `app.css`, `sw.js`,
   `version.json`, `manifest.json`, `icon-192.png`, `icon-512.png` (a pasta `supabase/` não precisa ir).
2. GitHub > Settings > Pages > Deploy from a branch > `main` / `(root)`.
3. Endereço: `https://<usuario>.github.io/<repositorio>/`.

## Abrir na TV
- **Android TV / Google TV**: instale "Fully Kiosk Browser" (melhor: tela cheia, abre sozinho ao ligar)
  ou "TV Bro"; informe o endereço como página inicial e ative tela cheia / iniciar com o sistema.
- **Samsung (Tizen) / LG (webOS)**: abra o navegador nativo, acesse o endereço, coloque em tela cheia
  e defina como página inicial.
- Na primeira abertura aparece um código de 6 dígitos: aprove em **PCP > TVs**. Depois disso a TV
  fica pareada (mesmo desligando). Se for revogada no PCP, volta a mostrar um código novo.

## Tela de espera
No **PCP > TVs**, o botão "Colocar em espera" de cada TV tira as telas e mostra só uma imagem,
com a hora e a data embaixo (em até ~15 s). "Sair da espera" volta à rotação normal.
A imagem é a mesma para todas as TVs e é trocada no card "Tela de espera" do PCP (JPG ou PNG;
o PCP reduz para até 1920x1080). Sem imagem, aparece o logo LION.

## Publicar nova versão
Altere os arquivos, mude o número em `version.json` (ex.: `{"versao":"2"}`) e faça push.
Em até ~15 s cada TV ligada percebe a mudança e recarrega sozinha.
Para forçar recarga de uma TV específica sem publicar: botão "Recarregar TV" no PCP.
