<img src="assets/icon.svg" width="56" height="56" alt="">

# Slash Swarm

Coordene uma equipe de agentes na conversa do T3 Code. Acompanhe o trabalho no terminal externo, no terminal remoto do T3 ou em uma página privada no navegador. A conversa principal escolhe os modelos e recebe os resultados dos subagentes.

## Começar no T3 Code

Em uma sessão com a skill instalada, escolha `/swarm` no menu ou digite `$swarm`. Envie o objetivo na mesma mensagem.

```text
/swarm Investigue a falha no checkout. Desenhe o fluxo, reproduza com testes,
corrija o problema e peça a um crítico novo que tente quebrar a solução.
```

- `/swarm status` consulta o quadro sem iniciar trabalho.
- `/swarm open` reabre a TUI externa.
- `/swarm resume` retoma um objetivo que ficou pausado.
- `/swarm web` solicita o painel remoto somente leitura.

O [menu de comandos do T3](https://t3.codes/docs/composer) usa as skills do provedor selecionado. Se a conversa já estava aberta durante a instalação, use **Restart agent session** na paleta de comandos ou abra uma conversa nova. Se o menu de skills estiver oculto, use `$swarm`.

A [skill](skills/swarm/SKILL.md) conduz a conversa coordenadora. Ela usa `delegate_task` dentro do T3 para que cada trabalhador seja um subagente visível. A CLI prepara as atribuições e guarda os resultados. O [MCP para clientes externos do T3](https://t3.codes/docs/outside-agents) não tem acesso a essa ferramenta. Executar `swarm run` no shell inicia o modo independente via Codex CLI.

## Acompanhar a equipe

| Ação do projeto      | Resultado                                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Swarm · terminal** | Mostra o quadro no terminal integrado do T3, inclusive para um cliente remoto conectado.                                                            |
| **Swarm · web**      | Inicia o visualizador privado em loopback. Abra o link impresso no navegador do T3 ou cole o link na tela de acesso.                                |
| **Swarm · demo**     | Simula um checkout com mensagens, ajuda, testes e duas revisões. Usa processos MCP reais e decisões roteirizadas, sem consumir créditos de modelos. |

As ações estão em [t3.json](t3.json). Em outro checkout, importe-as em **Settings → Projects → Actions**. [Referência de ações do T3](https://t3.codes/docs/t3-json).

Para acompanhar de outro computador, mantenha o host ativo. Entre em [app.t3.codes](https://app.t3.codes) com a mesma conta do T3 Connect, selecione a máquina, abra o projeto e execute uma das ações acima. No navegador remoto do T3, abra o endereço local impresso por **Swarm · web**. No aplicativo desktop remoto, também é possível encaminhar a porta pela lista de servidores. Veja [acesso remoto do T3](https://t3.codes/docs/remote-access).

A página usa a mesma TUI, redimensiona o conteúdo e oferece botões de navegação. Ela só aceita leitura. O link contém uma chave temporária no fragmento após `#`. Compartilhe-o apenas com quem pode ver o quadro e os canais da identidade selecionada. O servidor usa `127.0.0.1` e não cria um túnel público. Encerre a ação com Ctrl+C para invalidar o link. O acesso remoto depende do T3 Connect já configurado no host.

| Tecla                                      | Ação                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| 1 a 4, Tab e Shift+Tab                     | Alternar entre equipe, tarefas, mensagens e atividade                                            |
| ↑, ↓, j, k, Home, End, Page Up e Page Down | Percorrer uma lista ou seus detalhes                                                             |
| Enter e Esc                                | Abrir e fechar detalhes, incluindo evidências, uso e duração                                     |
| c                                          | Alternar entre canais acessíveis                                                                 |
| m                                          | Enviar mensagem no canal atual como a identidade exibida, apenas no terminal                     |
| g                                          | Ver o objetivo e a síntese da coordenação                                                        |
| ?                                          | Mostrar os atalhos                                                                               |
| q                                          | Fechar o monitor. No executor local, confirme com q novamente para interromper processos ativos. |

Fechar a TUI externa que acompanha o T3 mantém os subagentes do T3 em execução. No modo independente, o terminal também aceita **n** para iniciar, **r** para retomar e **M** para mudar o modelo do coordenador.

## Como o time funciona

Toda equipe nasce com coordenador, responsável por testes e responsável pelo desenho do fluxo. O coordenador seleciona os modelos, inclusive o dos críticos, antes da execução. Ele pode recrutar novos especialistas ou substituir alguém sem mudar a autoria histórica. A troca revoga o acesso anterior e transfere trabalho pendente. As conversas privadas continuam com seus participantes originais.

O quadro contém título, descrição, responsável, dependências, estado, progresso, tags, metadados JSON e resultado. Cada alteração usa a revisão atual. O tempo ativo pausa quando uma tarefa é bloqueada. O histórico separa duração de execução, tempo em sandbox, uso reportado pelo provedor, custos informados, notas e dados extras. Valores de uso indisponíveis aparecem como `—` ou `null`. O T3 pode fornecer horários e modelo sem fornecer tokens ou preço.

Os trabalhadores podem delegar, pedir ajuda e solicitar um crítico independente. Um pedido de ajuda do responsável pausa a tarefa. A resposta recoloca o trabalho na fila. Cada crítica usa uma identidade nova e uma revisão específica. Um parecer sobre uma versão antiga nunca aprova a versão nova.

## Docker sob demanda

O operador escolhe o ambiente na criação da sessão. O agente chama `sandbox_exec` pelo MCP quando precisar executar um script isolado. Cada chamada recebe um diretório temporário e os anexos autorizados que o agente selecionar. O projeto, o banco e o socket Docker do host ficam fora do convidado. O próprio agente continua no T3, com as permissões definidas pelo T3 para suas outras ferramentas.

| Opção                 | Comportamento                                                                                                                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--sandbox sbx`       | MicroVM local do [Docker Sandboxes](https://docs.docker.com/sandboxes-cli/get-started/) com um núcleo, 1 GiB, bloqueio de saída solicitado ao `sbx`, sem skills compartilhadas ou servidores MCP do host. |
| `--sandbox container` | Contêiner explícito no contexto Docker escolhido pelo operador. Usa imagem local `node:24-bookworm-slim`, UID 1000, rede desativada, raiz somente leitura, 384 MiB e até 64 processos.                    |
| `--sandbox off`       | Desativa a ferramenta. Padrão da CLI.                                                                                                                                                                     |

Para verificar as opções separadamente, execute os comandos correspondentes. Para a microVM, instale o [CLI sbx](https://docs.docker.com/sandboxes-cli/install/) e faça `sbx login` no host. Para o contêiner, se faltar a imagem, use `docker pull node:24-bookworm-slim` no contexto escolhido.

```sh
swarm sandbox --sandbox sbx
swarm sandbox --sandbox container
```

O sistema nunca troca a microVM por um contêiner nem executa o script no host em caso de erro. O tempo padrão do script é de 30 segundos e o máximo é 120. Reserve tempo adicional para criar e remover a VM. Até quatro ambientes podem operar simultaneamente, um por agente. O log registra o resultado sem copiar a saída privada para o quadro.

## Instalar em outra máquina

Requer Node.js 24.14 ou mais recente e npm. No diretório do projeto, faça a instalação e valide a demonstração.

```sh
npm ci
npm run check
npm run demo
```

Para disponibilizar o comando e a skill em outros projetos, use o pacote instalado no usuário ou instale o arquivo `.tgz` gerado por `npm pack`. O exemplo pressupõe que ainda não exista uma skill chamada swarm.

```sh
npm pack
npm install --global ./slash-swarm-0.1.0.tgz
mkdir -p "${CODEX_HOME:-$HOME/.codex}/skills"
ln -s "$(npm root --global)/slash-swarm/skills/swarm" "${CODEX_HOME:-$HOME/.codex}/skills/swarm"
```

No T3, a coordenação registra o servidor `slash_swarm` apenas no projeto escolhido. As novas sessões de trabalho recebem as ferramentas do projeto. Para importar personas e skills ECC na primeira inicialização, aponte `SWARM_ECC_ROOT` ou `--ecc` para um checkout confiável com `agents/` e `skills/`. Também é possível passar `--agents DIR` várias vezes. Os arquivos Markdown são copiados para a memória da equipe. Scripts auxiliares não são executados pela importação. A seleção de modelo permanece com o coordenador.

## Modo independente

```sh
swarm init --model MODELO_DO_COORDENADOR --models MODELO_DO_COORDENADOR,MODELO_DE_TESTE
swarm run "Reproduzir a falha e apresentar evidências"
swarm board --json
swarm web --port 4391
```

O executor local usa `codex exec`, uma sessão efêmera e uma conexão MCP por tentativa. Use uma CLI compatível com os parâmetros em [src/codex.ts](src/codex.ts). Por padrão o acesso ao projeto é de leitura. Use `--write` quando quiser permitir escrita no workspace aos agentes que não são críticos. O executor permite alterações no servidor MCP privado da execução, com a [opção por servidor do Codex](https://developers.openai.com/codex/mcp). Os limites padrão são quatro trabalhadores, 24 tentativas por execução e 900 segundos por tentativa. Configure `--parallel`, `--limit` e `--timeout` para alterar esses valores. `swarm resume` retoma um objetivo local e `swarm work` processa a fila local sem criar outro objetivo. A fila do T3 pertence à conversa do T3.

No bash ou zsh, `eval "$(swarm shell)"` oferece o atalho literal `/swarm` durante aquela sessão de terminal. Para subagentes nativos, invoque a skill na conversa do T3.

Veja o [guia do MCP e recuperação](docs/mcp.md) e o [relatório de validação](docs/verification.md).
