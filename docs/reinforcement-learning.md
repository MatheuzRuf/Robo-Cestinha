# Treinamento de Legends com reinforcement learning

O primeiro agente aprende decisões ofensivas usando `MaskablePPO`. O ambiente
retorna o estado em cada decisão do time controlado e avança o adversário com a
heurística padrão até o próximo ataque. O episódio é limitado por decisões e
transições para manter o treino previsível.

## Recompensa e ações

A recompensa de cada decisão é a mudança do saldo de pontos do time controlado:
uma cesta própria contribui `+2` ou `+3`, e uma cesta adversária `-2` ou `-3`.
Passe, movimento, erro de arremesso e perda de bola não recebem pontos diretos;
seus efeitos são aprendidos pelo resultado no placar. Assim, a recompensa mede
pontuação real, sem bônus artificiais para uma ação específica.

O vetor de observação (66 valores) inclui placar, relógio, posição e atributos do
condutor, companheiros e defensores. As 13 ações codificam arremesso, passe para
um dos quatro companheiros e oito direções de movimento. Uma máscara impede que
o agente selecione ações ilegais.

## Treinar e comparar

Instale as dependências opcionais de RL e treine usando o catálogo processado:

```bash
uv sync --extra rl
PYTHONPATH=backend/src uv run python backend/scripts/train_legends_rl.py \
  --home-team lal --away-team bos --side home --timesteps 200000 \
  --eval-runs 30 --eval-iterations 400 --output models/legends-ppo
```

O comando grava o modelo `.zip` e um manifesto `.json` com a versão, recompensa,
configuração e comparação em seeds reservadas entre a heurística padrão, a
política Legends por valor esperado e PPO. O benchmark é do simulador e não
representa validação contra partidas reais.

Para usar o agente treinado nas partidas da aplicação, configure
`LEGENDS_MODEL_PATH` apontando para o `.zip` gerado. Sem essa configuração, o
modo Legends existente continua usando a política por valor esperado. Um caminho
configurado inválido ou dependências de inferência ausentes geram erro explícito,
sem fallback silencioso.

O primeiro modelo controla apenas decisões ofensivas. Defesa, rebotes e
movimentação sem a bola continuam limitados pelas regras atuais do simulador.
