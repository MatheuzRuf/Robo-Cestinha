# Treinamento de Legends com reinforcement learning

O agente treinado aprende decisões ofensivas usando `MaskablePPO`
(`sb3-contrib`). O ambiente Gymnasium (`LegendsPossessionEnv`, em
`backend/src/app/engine/rl_environment.py`) retorna o estado em cada decisão do
time controlado, salta automaticamente transições de reposição (`pending_kickoff`
e `awaiting_inbound`) e avança o adversário com a heurística padrão até a
próxima posse ofensiva. O episódio é limitado por decisões (`128`) e transições
por passo (`128`) para manter o treino previsível.

## Recompensa, observação e máscara de ações

A recompensa de cada decisão é a mudança do saldo de pontos do time controlado:
uma cesta própria contribui `+2` ou `+3`, e uma cesta adversária `-2` ou `-3`.
Passe, movimento, erro de arremesso e perda de bola não recebem pontos diretos;
seus efeitos são aprendidos pelo resultado no placar. Assim, a recompensa mede
pontuação real, sem bônus artificiais para ações intermediárias.

- **Observação (`Box(66,)`, `float32`):** inclui 6 variáveis de contexto
  (relógio de posse, relógio do quarto, quarto, placar próprio, placar
  adversário e saldo), 7 atributos/coordenadas para o portador da bola e para
  cada um dos 4 companheiros em quadra (`x` canônico normalizado para que a
  cesta atacada fique sempre em `x = 1.0`, `y`, `two_pt_pct`, `three_pt_pct`,
  `turnover_rate`, `current_stamina`, `usage_rate`) e 5 para cada um dos 5
  defensores (`x`, `y`, `steal_rate`, `block_rate`, `foul_rate`).
- **Ações (`Discrete(13)`):** `0` = arremesso, `1..4` = passe para os quatro
  companheiros em quadra, `5..12` = movimento nas oito direções cardinais e
  diagonais (`N, NE, E, SE, S, SW, W, NW`).
- **Máscara (`action_mask`):** impede ações ilegais — o arremesso (`0`) obedece
  a `can_shoot_from_position()` (bloqueia arremessos do campo de defesa fora de
  desespero `<= 2 s`, últimos `10 s` do quarto ou clutch time nos últimos 5 min
  do 4º quarto/OT), e cada direção de movimento só fica habilitada se a célula
  estiver livre e reduzir estritamente a distância até o aro.

## Treinar e comparar

Instale as dependências opcionais de RL e treine usando o atalho do `Makefile`
(ou chamando o script diretamente):

```bash
uv sync --extra rl
make train-rl
```

Isso executa:

```bash
PYTHONPATH=backend/src uv run --extra rl python backend/scripts/train_legends_rl.py \
  --timesteps 200000 --eval-runs 30 --eval-iterations 400 \
  --output backend/models/legends-ppo
```

O comando grava o modelo `backend/models/legends-ppo.zip` e o manifesto
`backend/models/legends-ppo.json` com versão (`legends-ppo-v1`), recompensa,
configuração e comparação em 30 seeds reservadas (`100000..100029`, `LAL`
mandante vs `BOS` visitante, 400 transições por partida).

Resultados registrados no manifesto atual (`backend/models/legends-ppo.json`):

| Política | Saldo médio (`LAL - BOS`) | Vitórias dos Lakers |
| --- | ---: | ---: |
| Heurística (`heuristic-v1`) | `-0,17` | `14 / 30` (`46,7%`) |
| Legends EV (`legends-ev-v1`) | `+5,57` | `20 / 30` (`66,7%`) |
| Legends PPO (`legends-ppo-v1`) | `+13,63` | `29 / 30` (`96,7%`) |

Esse benchmark mede desempenho dentro das regras do simulador em um confronto
específico e não representa validação contra partidas reais da NBA.

## Uso na aplicação

Na interface da chave (`BracketTree`), cada lado de uma partida pronta pode
alternar entre **Heurística**, **Legends EV** (`legends_ev`) e **Legends RL**
(`legends_rl`), enviados em `legendsPolicies` para
`POST /matches/{match_id}/simulation`.

- O backend usa `LEGENDS_MODEL_PATH` quando configurado ou, por padrão, o
  artefato versionado `backend/models/legends-ppo.zip`.
- Se o arquivo `.zip` não estiver presente, uma seleção `legends_rl` faz
  fallback automático para `legends_ev` (`LegendsPolicy`).
- Chamar `load_trained_legends_policy()` diretamente com um caminho inexistente
  ou sem `sb3-contrib` instalado levanta erro explícito.
- Quando os dois lados usam políticas Legends distintas (`legends_ev` e
  `legends_rl`), a simulação registra `policy_version = "legends-mixed-v1"`.

O modelo controla apenas decisões ofensivas; defesa, rebotes e movimentação sem
a bola continuam governados pelas regras do simulador.
