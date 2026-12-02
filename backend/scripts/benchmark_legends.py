"""Compare the Legends policy with the baseline across reproducible seeds."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.data_ingestion.schemas import validate_processed_output
from app.engine.entities import LiveTeam
from app.engine.match_runner import MatchRunner

DATA_DIR = Path(__file__).resolve().parents[2] / "data" / "processed"


def main() -> None:
    """Run paired baseline and Legends simulations and print aggregate metrics."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home-team", default="lal")
    parser.add_argument("--away-team", default="bos")
    parser.add_argument("--iterations", type=int, default=400)
    parser.add_argument("--runs", type=int, default=30)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()
    if args.iterations < 1 or args.runs < 1:
        parser.error("--iterations and --runs must be greater than zero")

    with (DATA_DIR / "players.json").open() as players_file:
        players_json = json.load(players_file)
    with (DATA_DIR / "teams.json").open() as teams_file:
        teams_json = json.load(teams_file)
    players, teams = validate_processed_output(players_json, teams_json)

    teams_by_id = {team.team_id: team for team in teams}
    home = teams_by_id[args.home_team]
    away = teams_by_id[args.away_team]

    baseline_home_scores = []
    legends_home_scores = []
    baseline_wins = 0
    legends_wins = 0

    for run_index in range(args.runs):
        seed = args.seed + run_index
        baseline = MatchRunner(
            LiveTeam.from_team_and_players(home, players),
            LiveTeam.from_team_and_players(away, players),
            seed=seed,
        ).run_simulation(args.iterations)
        legends = MatchRunner(
            LiveTeam.from_team_and_players(home, players),
            LiveTeam.from_team_and_players(away, players),
            seed=seed,
            legends_sides=["home"],
        ).run_simulation(args.iterations)

        baseline_home_scores.append(baseline.home_score)
        legends_home_scores.append(legends.home_score)
        baseline_wins += baseline.winner_team_id == home.team_id
        legends_wins += legends.winner_team_id == home.team_id

    baseline_average = sum(baseline_home_scores) / args.runs
    legends_average = sum(legends_home_scores) / args.runs
    print(f"Matchup: {home.abbreviation} vs {away.abbreviation}")
    print(f"Runs: {args.runs}; transitions per run: {args.iterations}")
    print(
        f"Baseline home mean points: {baseline_average:.1f}; "
        f"home wins: {baseline_wins}/{args.runs}"
    )
    print(
        f"Legends home mean points: {legends_average:.1f}; "
        f"home wins: {legends_wins}/{args.runs}"
    )


if __name__ == "__main__":
    main()
