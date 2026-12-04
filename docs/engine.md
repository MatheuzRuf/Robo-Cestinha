# Engine de simulação

Este guia explica, em português, como funciona cada bloco de
`backend/src/app/engine/`. O engine é independente da API, do SQLAlchemy e do
banco de dados: ele recebe modelos de times e jogadores, simula a partida em
memória com aleatoriedade determinística (`random.Random(seed)`) e devolve um
`EngineSimulationResult` (usado pela API/frontend) ou um `MatchLog` (modo legado
por quartos).

## Visão geral do fluxo

```mermaid
flowchart TD
    Dados[Catálogo / MatchEngineAdapter] --> Entidades[LiveTeam, LivePlayer e GameState]
    Entidades --> Runner[MatchRunner]
    Runner --> Relogio[GameClock]
    Runner --> FSM[StateMachine]
    FSM --> Policy{ActionPolicy}
    Policy --> Heur[HeuristicPolicy]
    Policy --> EV[LegendsPolicy EV]
    Policy --> PPO[TrainedLegendsPolicy PPO]
    FSM --> Heuristicas[heuristics.py]
    FSM --> Movimento[movement.py]
    Runner --> Resultado[EngineSimulationResult<br/>frames + events + placar]
```

No fluxo principal usado pela API (`MatchRunner.run_simulation(max_iterations)`):

1. `MatchEngineAdapter` (ou um script CLI) constrói `LiveTeam` e `LivePlayer` a
   partir dos atributos validados.
2. `MatchRunner` inicializa `GameState`, `GameClock`, o gerador `random.Random(seed)`,
   as posições de salto inicial (tip-off) e as políticas configuradas por lado.
3. Um frame inicial (`iteration=0`) e o evento `game_started` são capturados.
4. A cada iteração, `StateMachine.resolve_next_transition()` executa exatamente
   uma transição atômica (passe, drible, arremesso, reposição pós-cesta ou passe
   de fundo), aplica fadiga e reposiciona os jogadores sem a bola via
   `movement.py`.
5. Se o placar estiver empatado ao atingir `max_iterations`, a engine entra em
   prorrogação por morte súbita (`overtime_started`) até uma equipe pontuar
   (`termination_reason="overtime_score"`).
6. Ao final, emite `game_finished` e retorna `EngineSimulationResult` com
   `N + 1` frames, todos os eventos ordenados, placar final, vencedor,
   `legends_sides` e `policy_version`.

## `clock.py`: controle do tempo

`GameClock` mantém dois contadores principais:

- `game_clock_remaining`: tempo restante do período (padrão 720 s = 12 min; 300 s
  em prorrogação);
- `shot_clock_remaining`: tempo restante da posse (24 s em posse nova; 14 s após
  rebote ofensivo).

Constantes relevantes usadas pelas políticas e heurísticas:

- `DESPERATION_CLOCK_THRESHOLD_SECONDS = 2.0`: arremesso obrigatório no estouro
  do relógio de posse;
- `BACKCOURT_SHOT_FINAL_GAME_SECONDS = 10.0`: libera arremesso do campo de defesa
  nos 10 s finais do período;
- `CLUTCH_TIME_REMAINING_SECONDS = 300.0`: `is_clutch_time(quarter, game_clock)`
  ativa modificador de clutch e arremessos de emergência nos últimos 5 min do 4º
  quarto ou prorrogação (`quarter >= 4`).

No modo `run_simulation()`, `_refill_clock()` inicia um novo período sempre que
`game_clock_remaining < 60.0`, reposicionando os jogadores no centro da quadra e
emitindo um evento `kickoff` (`reason="quarter_start"`).

## `grid.py`: quadra discreta (`15 × 7`)

A quadra é discretizada em uma matriz de **15 colunas por 7 linhas** (`105`
células, `x ∈ [0, 14]`, `y ∈ [0, 6]`), sem saída de quadra (`CourtPosition`
limita automaticamente qualquer coordenada ao intervalo válido):

- `RIM_A = (0, 3)` (cesta defendida pelo mandante / atacada pelo visitante);
- `RIM_B = (14, 3)` (cesta defendida pelo visitante / atacada pelo mandante);
- `grid_to_court_ft()` mapeia linearmente a grade `15 × 7` para as dimensões
  reais da NBA (`94 × 50 ft`), com aros em `(5.25, 25.0)` e `(88.75, 25.0)` ft;
- `is_three_pointer()` compara `distance_to_hoop_ft()` ao arco real de
  `THREE_POINT_RADIUS_FT = 23.75` ft;
- `MAX_NORMAL_SHOT_RANGE_FT = 31.0` ft define o alcance máximo de arremesso
  normal da heurística.

Limiares de realismo espacial (em células da grade):

| Constante | Valor | Uso |
| --- | --- | --- |
| `ON_BALL_STEAL_MAX_DIST` | `1.05` | Distância máxima do marcador para desarme ou falta no condutor |
| `PASS_INTERCEPT_MAX_DIST` | `0.72` | Largura do corredor de passe para interceptação |
| `PASS_DIRECT_BLOCK_DIST` | `0.45` | Obstrução direta da trajetória do passe (risco elevado) |
| `REBOUND_MAX_CELLS` | `4.25` | Raio de disputa prioritária de rebote ao redor do aro |

## `entities.py`: estado vivo da partida

- `LivePlayer`: versão mutável de um jogador do catálogo, mantendo atributos,
  `current_stamina`, `court_pos`, faltas e contadores. A cada transição,
  `record_minutes()` reduz `current_stamina` em `0.0005 × Δt × multiplicador`
  (piso `0.20`), com multiplicador `1.35` para o portador da bola.
- `LiveTeam`: organiza `players`, `on_court` (até 5 titulares `is_starter`,
  completados do banco se necessário) e `bench`. `select_ball_handler()` sorteia
  o condutor ponderado por `usage_rate`.
- `GameState`: mantém os dois times, `GameClock`, `possession_team_id`,
  `active_handler_id`, `last_passer_id`, além das flags de reposição pós-cesta
  `pending_kickoff` e `awaiting_inbound`.

## `movement.py`: movimentação sem a bola

Após cada transição normal ou de reposição, `reposition_players()` move os nove
jogadores sem a bola sem colisões:

- **Espaçamento ofensivo:** distribui os atacantes por faixas verticais de acordo
  com `position5` (`PG`, `SG`, `SF`, `PF`, `C`), empurrando pivôs para perto do
  aro, alas para os flancos e armadores para o perímetro.
- **Marcação individual e proteção de aro:** pareia defensores 1-a-1 com os
  atacantes, posicionando cada marcador entre seu oponente e a cesta defendida;
  quando a bola cruza o meio da quadra, pivôs recuam para proteger o aro.
- **Deslocamento livre de colisões:** tenta passo guloso entre os 8 vizinhos em
  direção ao alvo e recorre a busca em largura (BFS) quando bloqueado.

## `heuristics.py`: regras probabilísticas e realismo espacial

| Função | Responsabilidade |
| --- | --- |
| `can_shoot_from_position` | Bloqueia arremessos do campo de defesa fora de desespero (`<= 2 s`), finais do período (`<= 10 s`) ou clutch. |
| `decide_handler_action` | Escolhe `SHOOT`, `PASS` ou `MOVE` pela distância ao aro e urgência do relógio (`<= 7 s` → rampa até `90%`; `<= 2 s` → `SHOOT`). |
| `resolve_pass_teammate` | Pondera colegas por `usage_rate` e progressão em direção à cesta. |
| `resolve_pass_outcome` | Projeta defensores no segmento do passe; sem defensores a `<= 0.72` células, o passe sempre completa. Suporta `safety_boost` para reposições. |
| `resolve_inbound_receiver` | Seleciona o recebedor mais próximo na reposição de fundo de quadra. |
| `legal_move_directions` / `decide_move_direction` | Passos livres entre os 8 vizinhos que aproximam estritamente o portador do aro. |
| `resolve_move_outcome` | Resolve `SUCCESS`, `STRIPPED`, `FOUL_DRAWN` (apenas em `IDLE`, chance-base `8%`) ou `HOLDS_BALL`, exigindo marcador a `<= 1.05` células. |
| `shot_make_probability` / `resolve_shot` | Combina `two_pt_pct`/`three_pt_pct`, bônus de garrafão (`<= 10 ft`, `+0.04`, teto `0.78`), decaimento quadrático além do arco de 3 pts (`max(0.08, 1 - ((dist - 23.75)/22)^2)`, piso `0.04`), fadiga (`stamina < 0.40`) e clutch (`quarter >= 4`, últimos 5 min). |
| `expected_shot_points` | Calcula `pontos × shot_make_probability(...)` incluindo ajuste de distância (usado por `LegendsPolicy`). |
| `resolve_rebound` | Disputa rebote entre jogadores até `4.25` células do aro combinando `0.04 + rebound_rate`, vantagem defensiva (`2.4×`) e proximidade `1 / (0.5 + dist^2.2)`. |

## `policies.py` e módulo RL (`rl_features.py`, `rl_environment.py`, `rl_policy.py`)

A interface `ActionPolicy` (Protocol) desacopla a escolha da ação ofensiva da
resolução física da jogada:

| Política | `policy_version` | Funcionamento |
| --- | --- | --- |
| `HeuristicPolicy` | `heuristic-v1` | Heurística probabilística padrão (`decide_handler_action`). |
| `LegendsPolicy` | `legends-ev-v1` | Valor esperado de 1 passo: compara `expected_shot_points` do arremesso (se `can_shoot_from_position`), do melhor passe descontado pelo risco de turnover e do melhor drible legal descontado pelo risco de desarme. |
| `TrainedLegendsPolicy` | `legends-ppo-v1` | Política neural treinada offline via `sb3_contrib.MaskablePPO` sobre 66 features e 13 ações mascaradas (incluindo `can_shoot_from_position`). |
| Combinação por lado | `legends-mixed-v1` | Quando um lado usa `legends_ev` e o outro usa `legends_rl` na mesma partida. |

Cada lado (`home` / `away`) pode selecionar sua política de forma independente.
Mais detalhes em [`reinforcement-learning.md`](./reinforcement-learning.md) e
[`heuristics-policies-reinforcement-learning.md`](./heuristics-policies-reinforcement-learning.md).

Para comparar políticas em seeds reproduzíveis:

```bash
PYTHONPATH=backend/src uv run python backend/scripts/benchmark_legends.py \
  --home-team lal --away-team bos --runs 30 --iterations 400
```

## `state_machine.py`: transições e reposição pós-cesta

`StateMachine.resolve_next_transition()` (fluxo de produção) trata:

1. **Reposição pós-cesta em duas transições:** após cesta convertida, marca
   `pending_kickoff=True`; a transição seguinte reorganiza os times na formação
   de fundo (`_resolve_kickoff_reset`, `phase="kickoff"`), e a transição seguinte
   executa o passe de reposição protegido (`_resolve_inbound_pass`,
   `safety_boost=0.5`, erro máximo `5%`).
2. **Ação ofensiva normal:** consulta a `ActionPolicy` configurada para o time
   com a posse (`PASS`, `MOVE` ou `SHOOT`).
3. **Resolução e efeitos:**
   - `PASS` completo atualiza `active_handler_id` e `last_passer_id`; interceptação
     gera `turnover` + `pass_intercepted` e inverte a posse.
   - `MOVE` avança o portador, ou resulta em `turnover` (desarme), `foul` (em
     `IDLE`) ou `holds`.
   - `SHOOT` convertido soma 2 ou 3 pontos, credita assistência a `last_passer_id`
     e aciona `pending_kickoff`; arremesso errado chama `resolve_rebound()`
     (rebote ofensivo mantém posse com relógio de 14 s; defensivo inverte a posse
     com 24 s).
4. **Relógio, fadiga e reposicionamento:** consome tempo da ação (violação de
   24 s inverte a posse), aplica queda de stamina e chama `reposition_players()`.

*(O método legado `resolve_possession()` / `run_match()` permanece disponível para
os scripts de demo CLI, mas ainda usa rebote simplificado e não entra em
prorrogação.)*

## Demos CLI

A partir de `backend/`:

```bash
PYTHONPATH=src uv run python -m app.engine.demo
PYTHONPATH=src uv run python -m app.engine.visual_demo
```

## Limites atuais

- Faltas registradas não geram lances livres (`ft_pct` ainda não entra na
  resolução), nem exclusão por limite de faltas.
- Não há substituições de banco nem pedidos de tempo durante a partida.
- A probabilidade de arremesso não aplica penalidade de contestação do marcador
  nem tocos (`block_rate` entra apenas no vetor de observação do PPO e no radar
  da interface).
- As políticas Legends controlam apenas ações ofensivas; defesa, rebotes e
  movimentação sem a bola seguem as regras do simulador.
- `MatchEngineAdapter` envia valores neutros para `team_stats` (`pace`, `off_rtg`,
  `def_rtg`); apenas os atributos dos jogadores influenciam a simulação.
