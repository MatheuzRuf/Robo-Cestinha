"""Train and evaluate the offline Legends reinforcement-learning policy."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Literal, cast

from app.data_ingestion.schemas import validate_processed_output
from app.engine.entities import LiveTeam
from app.engine.match_runner import MatchRunner
from app.engine.policies import LEGENDS_RL_POLICY_VERSION
from app.engine.rl_environment import LegendsPossessionEnv
from app.engine.rl_policy import TrainedLegendsPolicy
from sb3_contrib import MaskablePPO

DATA_DIR = Path(__file__).resolve().parents[2] / "data" / "processed"
ACTION_DEFINITION = {
    "0": "shoot",
    "1-4": "pass_to_teammate_in_on_court_order",
    "5-12": "move_n_ne_e_se_s_sw_w_nw",
}


def main() -> None:
    """Run training and held-out comparisons against both baseline policies."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home-team", default="lal")
    parser.add_argument("--away-team", default="bos")
    parser.add_argument("--side", choices=("home", "away"), default="home")
    parser.add_argument("--timesteps", type=int, default=200_000)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--eval-runs", type=int, default=30)
    parser.add_argument("--eval-iterations", type=int, default=400)
    parser.add_argument("--output", type=Path, default=Path("models/legends-ppo"))
    args = parser.parse_args()
    if min(args.timesteps, args.eval_runs, args.eval_iterations) < 1:
        parser.error("timesteps and evaluation limits must be greater than zero")

    with (DATA_DIR / "players.json").open() as players_file:
        players_json = json.load(players_file)
    with (DATA_DIR / "teams.json").open() as teams_file:
        teams_json = json.load(teams_file)
    players, teams = validate_processed_output(players_json, teams_json)

    teams_by_id = {team.team_id: team for team in teams}
    if args.home_team not in teams_by_id or args.away_team not in teams_by_id:
        parser.error("Both team IDs must exist in the processed team catalog")
    home = teams_by_id[args.home_team]
    away = teams_by_id[args.away_team]

    def runner_factory(seed: int) -> MatchRunner:
        return MatchRunner(
            LiveTeam.from_team_and_players(home, players),
            LiveTeam.from_team_and_players(away, players),
            seed=seed,
        )

    env = LegendsPossessionEnv(runner_factory, controlled_side=args.side)
    model = MaskablePPO(
        "MlpPolicy",
        env,
        seed=args.seed,
        n_steps=512,
        batch_size=64,
        verbose=1,
    )
    model.learn(total_timesteps=args.timesteps)

    model_path = args.output
    if model_path.suffix != ".zip":
        model_path = model_path.with_suffix(".zip")
    model_path.parent.mkdir(parents=True, exist_ok=True)
    model.save(str(model_path))

    policy = TrainedLegendsPolicy(model)
    evaluation_seed = args.seed + 100_000
    results = {
        "heuristic":         _evaluate(
            runner_factory,
            cast(Literal["home", "away"], args.side),
            args.eval_runs,
            args.eval_iterations,
            evaluation_seed,
        ),
        "legends_ev": _evaluate(
            runner_factory,
            cast(Literal["home", "away"], args.side),
            args.eval_runs,
            args.eval_iterations,
            evaluation_seed,
            use_legends=True,
        ),
        "legends_ppo": _evaluate(
            runner_factory,
            cast(Literal["home", "away"], args.side),
            args.eval_runs,
            args.eval_iterations,
            evaluation_seed,
            use_legends=True,
            policy=policy,
        ),
    }

    manifest = {
        "policy_version": LEGENDS_RL_POLICY_VERSION,
        "reward": "controlled_team_score_delta_per_agent_decision",
        "controlled_side": args.side,
        "home_team": args.home_team,
        "away_team": args.away_team,
        "training_timesteps": args.timesteps,
        "training_seed": args.seed,
        "evaluation_seed_start": evaluation_seed,
        "evaluation_runs": args.eval_runs,
        "evaluation_iterations": args.eval_iterations,
        "actions": ACTION_DEFINITION,
        "evaluation": results,
    }
    manifest_path = model_path.with_suffix(".json")
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest, indent=2))
    print(f"Model: {model_path}")
    print(f"Manifest: {manifest_path}")


def _evaluate(
    runner_factory,
    side: Literal["home", "away"],
    runs: int,
    iterations: int,
    seed: int,
    *,
    use_legends: bool = False,
    policy: TrainedLegendsPolicy | None = None,
) -> dict[str, float]:
    score_differences = []
    wins = 0
    for run_index in range(runs):
        runner = runner_factory(seed + run_index)
        if use_legends:
            runner = MatchRunner(
                runner.state.home_team,
                runner.state.away_team,
                seed=seed + run_index,
                legends_sides=[side],
                legends_policy=policy,
            )
        result = runner.run_simulation(iterations)
        controlled_score = result.home_score if side == "home" else result.away_score
        opposing_score = result.away_score if side == "home" else result.home_score
        score_differences.append(controlled_score - opposing_score)
        wins += controlled_score > opposing_score

    return {
        "mean_score_difference": sum(score_differences) / runs,
        "win_rate": wins / runs,
    }


if __name__ == "__main__":
    main()
