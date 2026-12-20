# Slash Swarm

**Research Preview** · [English](README.en.md) · [Demonstração interativa](https://mateustozoni.github.io/slash-swarm/) · [Versões](https://github.com/mateustozoni/slash-swarm/releases) · [Licença MIT](LICENSE)

Coordene agentes de programação na conversa do **T3 Code**. Com `/swarm`, a conversa escolhe um modelo para cada agente e distribui as tarefas. O terminal mostra quem está trabalhando, as mensagens e o que ainda precisa de revisão.

```text
/swarm Investigue a falha no checkout. Reproduza o erro, corrija o fluxo
e peça a um agente novo que teste a solução.
```

![Terminal da demonstração do Slash Swarm com a equipe, o quadro de tarefas, o chat e a segunda revisão do checkout](docs/terminal.png)

## Teste sem gastar créditos

Com **Node.js 24.14+** e npm, instale a prévia e rode a demonstração local.

```sh
npm install -g https://github.com/mateustozoni/slash-swarm/releases/download/v0.1.0-research-preview.1/slash-swarm-0.1.0-research-preview.1.tgz
swarm demo
```

A demo usa processos MCP reais e decisões roteirizadas. Veja um crítico detectar duas tentativas de pagamento e outro conferir a correção. Pressione **Enter** para inspecionar uma tarefa e **q** para sair.

## Use no T3 Code com Codex

No macOS ou Linux, vincule a skill uma vez por usuário. Se já houver uma skill chamada `swarm`, confira o destino antes de continuar.

```sh
mkdir -p "${CODEX_HOME:-$HOME/.codex}/skills"
ln -s "$(npm root -g)/slash-swarm/skills/swarm" "${CODEX_HOME:-$HOME/.codex}/skills/swarm"
```

Abra uma conversa nova no projeto e envie `/swarm` com o objetivo. Se a skill não aparecer no menu, use `$swarm`. Na primeira execução, a coordenação registra o MCP no projeto e abre o monitor. Agentes reais usam a conta do provedor escolhido.

| Na conversa do T3 | Resultado                                     |
| ----------------- | --------------------------------------------- |
| `/swarm status`   | Consulta o progresso sem criar trabalho       |
| `/swarm open`     | Reabre o terminal externo                     |
| `/swarm resume`   | Retoma um objetivo pausado                    |
| `/swarm web`      | Orienta o acesso ao painel privado de leitura |

## Como a equipe trabalha

- O coordenador escolhe os modelos, distribui o trabalho e pode trocar especialistas.
- Os agentes de fluxo e testes compartilham arquivos, conversam em grupos ou DMs e pedem ajuda pelo MCP.
- Cada tarefa guarda tempo, evidências e uso reportado. Um crítico novo avalia uma revisão específica.

**Esta prévia é experimental.** Comece em um projeto de teste. A disponibilidade de tokens e custos depende do provedor. O Docker opcional isola scripts solicitados pelos agentes. As demais ferramentas mantêm as permissões do T3.

[Instalação, Docker e acesso remoto](docs/guide.md) · [Ferramentas MCP](docs/mcp.md) · [Validação](docs/verification.md) · [Relatar problema](https://github.com/mateustozoni/slash-swarm/issues)
