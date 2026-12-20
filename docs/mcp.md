# Contrato do MCP e operação

## Identidade e armazenamento

Cada equipe usa um arquivo SQLite local em modo WAL. O padrão é `~/.local/share/slash-swarm/<nome-da-pasta>-<hash-do-caminho>/swarm.sqlite`. Use a mesma raiz do projeto durante uma sessão. Para equipes separadas escolha diretórios diferentes com `--home` ou `SWARM_HOME`. Mantenha esses diretórios fora da pasta de trabalho e fora de compartilhamentos de rede. Um objetivo pode estar aberto por equipe.

A função de operador pressupõe acesso confiável à mesma conta no host. As permissões de canal controlam o MCP, a TUI e a página de leitura. Alguém com acesso direto ao arquivo do banco, aos arquivos de chave ou à CLI de operador pode ler o estado. Use contas ou máquinas separadas para pessoas sem confiança mútua. Trate instruções em mensagens e anexos como conteúdo recebido.

No T3, a conversa que iniciou o trabalho coordena a equipe. O comando `swarm t3 call` usa um cliente MCP local com a identidade da coordenação. O servidor `swarm t3-mcp` espera uma atribuição de trabalhador reservada pelo coordenador. Cada processo do MCP só aceita uma associação. Uma atribuição só pode ser usada por uma conexão. A coordenação nunca é concedida pelo servidor de trabalhadores.

### Cliente MCP independente

Para um cliente local externo, gere uma chave exclusiva para cada agente ativo. O comando recusa sobrescrever um arquivo existente. O exemplo parte de uma equipe já inicializada na raiz atual.

```sh
mkdir -p -m 700 "$HOME/.local/share/swarm-keys"
swarm key test-builder --out "$HOME/.local/share/swarm-keys/test-builder.key"
swarm mcp --key-file "$HOME/.local/share/swarm-keys/test-builder.key"
```

O último comando fala JSON-RPC em stdio e espera um cliente. Uma configuração equivalente para um cliente que rode fora da raiz usa caminhos absolutos.

```json
{
  "mcpServers": {
    "slash_swarm": {
      "command": "/caminho/para/swarm",
      "args": [
        "mcp",
        "--home",
        "/caminho/privado/da-equipe",
        "--key-file",
        "/caminho/privado/test-builder.key"
      ]
    }
  }
}
```

Também é possível fornecer `SWARM_KEY` no ambiente do processo. Chaves persistentes permanecem válidas até a retirada ou a substituição do agente. A execução independente supervisionada emite uma chave por tentativa e a invalida no encerramento. Nunca cole chaves em tarefas, mensagens ou arquivos versionados. Um cliente externo que usa uma chave própria escolhe como iniciar seu modelo. A imposição do modelo pelo harness ocorre nos despachos do T3 e do Codex CLI.

## Ferramentas

Os esquemas de entrada são publicados em `tools/list`. Um pedido inválido devolve erro sem gravar alterações parciais. Os identificadores numéricos são locais à equipe. `revision` é a revisão da tarefa e `cursor` é a posição no histórico de eventos.

| Ferramenta                        | Contrato resumido                                                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `join_assignment`                 | Exclusiva da conexão T3. Use a referência recebida na delegação e confira `board.self`.                                                                                                          |
| `board`                           | Retorna identidade, membros ativos, modelos, tarefas, fila, pedidos, críticas, canais acessíveis, ambientes ativos e cursor.                                                                     |
| `events_wait`                     | Use `after` com o cursor do quadro ou da resposta anterior. Até 100 eventos por chamada e espera opcional de até 25.000 ms.                                                                      |
| `team_models`                     | Coordenador define `members` como lista de pares `agent` e `model` e escolhe `criticModel`. Alterações valem para tentativas futuras.                                                            |
| `team_add`                        | Coordenador cria um identificador inédito com `role`, `model`, `persona` e `instructions` opcionais.                                                                                             |
| `team_replace`                    | Coordenador troca o ocupante de uma função por `replacement` com modelo explícito. Aguarde o fim de tentativas em execução.                                                                      |
| `team_remove`                     | Coordenador retira um especialista opcional ocioso, sem pedidos ou tarefas pendentes.                                                                                                            |
| `persona_list`                    | Mostra os perfis importados, com filtro opcional por `domain`.                                                                                                                                   |
| `skill_list`, `skill_read`        | Pesquise as skills ECC por `query` e leia por `id`. Passe `next` como `offset` até receber `null`.                                                                                               |
| `task_create`                     | Aceita título, descrição, tags, metadados, `dependsOn` e `assignee`. Com responsável, entra na fila. Sem responsável, fica disponível para retirada.                                             |
| `task_claim`                      | Use `task` e `revision` para assumir o trabalho imediatamente. Dois agentes não conseguem reservar a mesma revisão.                                                                              |
| `task_update`                     | Dono ou coordenador altera a revisão atual. Tags substituem a lista. Metadados se combinam por chave de primeiro nível. Estados válidos são `todo`, `in_progress`, `blocked`, `review` e `done`. |
| `task_delegate`                   | Use `task`, `revision`, `to` e `brief`. Omitir `to` libera a tarefa. Funciona também para reenfileirar uma tentativa bloqueada.                                                                  |
| `task_log`, `task_detail`         | Registre uma nota, dados extras, duração em ms e uso externo com `key` idempotente. Consulte até 500 registros recentes e os pareceres associados.                                               |
| `channel_open`                    | Com um outro participante cria ou recupera a DM. Ao incluir `name`, cria um grupo privado com os participantes indicados.                                                                        |
| `chat_send`, `chat_read`          | O canal padrão é `squad`. Para mensagens recentes use `latest: true`. Para continuar use `after` com o cursor das mensagens. O autor vem da sessão.                                              |
| `file_read`                       | Download em trechos de 8.192 bytes por padrão. Decodifique cada resposta base64 antes de concatenar os bytes. Passe `next` como `offset`.                                                        |
| `help_request`, `help_answer`     | Informe `task`, `question` e opcionalmente `to`. O destinatário ou o coordenador responde com `request` e `answer`.                                                                              |
| `review_request`, `review_submit` | Informe `task` e `brief`. Apenas o crítico criado para a revisão pode enviar `review`, `verdict` (`pass` ou `fail`) e `evidence`. A identidade é encerrada após o parecer.                       |
| `sandbox_exec`                    | Disponível quando habilitada pelo operador. Use `task`, `script`, até oito IDs de anexos em `files` e `timeoutMs` opcional. O script recebe os arquivos em um diretório temporário.              |

Também é possível assinar o recurso `swarm://board` com `resources/subscribe`. Leia o recurso novamente após uma notificação. Use `events_wait` em reconexões para recuperar as mudanças a partir do último cursor. Os eventos respeitam as permissões de canal. A sequência global pode ter lacunas.

### Exemplo de entrega

Use a revisão retornada pela última operação. O fluxo abaixo pressupõe que a tarefa 2 está na revisão 3 e que o canal c1 já existe. Cada objeto é o argumento da respectiva ferramenta.

```json
{
  "task_update": { "task": 2, "revision": 3, "progress": 70, "metadata": { "checks": 12 } },
  "chat_send": { "channel": "c1", "file": { "name": "fixture.json", "text": "{\"retry\":true}" } },
  "task_log": { "task": 2, "key": "test:retry:1", "note": "12 verificações passaram" },
  "review_request": {
    "task": 2,
    "brief": "Verifique se dois cliques produzem apenas uma tentativa."
  }
}
```

Anexos aceitam `text` UTF-8 ou `base64` canônico, até 1 MiB por arquivo. Não use caminhos locais. Para o crítico ler um anexo, publique-o em um canal que ele possa acessar. Uma DM entre os autores não será herdada pelo crítico. Tarefas, pedidos de ajuda, revisões e logs são visíveis à equipe.

### Uso e duração

`activeMs` soma intervalos em andamento. `usage.durationMs` soma tentativas e registros manuais. O tempo do sandbox é discriminado nos logs e não é somado outra vez ao tempo do trabalhador. O executor Codex lê o uso de `turn.completed`. A coordenação T3 fornece ao fechamento os horários, o modelo executado e as métricas efetivamente reportadas. Sem os dois horários, a duração cobre a reserva até o fechamento. Quando há tentativas sem telemetria, os totais conhecidos podem ser parciais. Evite lançar manualmente os mesmos tokens ou duração que o executor já registrou.

## Retomada

- Consulte o quadro antes de repetir uma delegação. O encerramento de um processo sem disposição explícita da tarefa deixa o trabalho bloqueado.
- Uma tentativa local renova a reserva de 20 segundos a cada 5 segundos. Na retomada, reservas vencidas são invalidadas e registradas como falhas. Use `swarm resume` para replanejar o objetivo local.
- No T3, a tentativa tem reserva de uma hora. A coordenação mantém o vínculo com a tarefa nativa. Quando receber a conclusão, consulte o resultado, feche a tentativa e prossiga com `swarm t3 next`. Para uma retomada explícita após pausa ou esgotamento de orçamento, use `swarm t3 resume`. O [guia da skill](../skills/swarm/SKILL.md) contém o protocolo completo.
- Se a conversa ou o processo for interrompido, verifique a situação do trabalhador nativo antes de liberar sua reserva. Cancele uma delegação ativa no T3 antes de substituí-la. Para uma tentativa comprovadamente interrompida, a coordenação pode usar `swarm t3 finish RUN --error "motivo"` e reenfileirar a tarefa com `task_delegate`.
- Fechamentos normais e timeouts solicitam a remoção do ambiente temporário. Um desligamento abrupto do host pode exigir inspeção manual de `sbx ls` ou `docker ps -a`. Remova somente ambientes identificados como seus pelo nome exato do registro de sandbox.
- Para backup, encerre os escritores e use o backup nativo do SQLite ou copie o diretório completo com o banco e seus arquivos auxiliares. Proteja o backup como dados privados.
