.PHONY: bootstrap dev migrate reset-db format format-check report report-clean

bootstrap:
	cd backend && ./scripts/bootstrap.sh

dev: SHELL := /bin/bash
dev:
	@set +e; \
	(cd backend && ./scripts/dev.sh) & backend_pid=$$!; \
	(cd frontend && npm run dev) & frontend_pid=$$!; \
	trap 'kill "$$backend_pid" "$$frontend_pid" 2>/dev/null || true' INT TERM EXIT; \
	wait -n "$$backend_pid" "$$frontend_pid"; status=$$?; \
	kill "$$backend_pid" "$$frontend_pid" 2>/dev/null || true; \
	wait "$$backend_pid" "$$frontend_pid" 2>/dev/null || true; \
	exit "$$status"

migrate:
	cd backend && ./scripts/migrate.sh

reset-db:
	cd backend && ./scripts/reset-db.sh

format:
	uv run --extra dev ruff format backend

format-check:
	uv run --extra dev ruff format --check backend

stop:
	cd backend && docker compose down
	pkill -f "uvicorn app.api.main:app --reload" || true

LATEXMK ?= latexmk
REPORT_DIR := reports

report:
	cd $(REPORT_DIR) && $(LATEXMK) -pdf -interaction=nonstopmode -halt-on-error main.tex
	cd $(REPORT_DIR) && $(LATEXMK) -c
	rm -f $(REPORT_DIR)/main.bbl $(REPORT_DIR)/main.blg

report-clean:
	cd $(REPORT_DIR) && $(LATEXMK) -C

train-rl:
	PYTHONPATH=backend/src uv run --extra rl python backend/scripts/train_legends_rl.py \
	--timesteps 200000 \
	--eval-runs 30 \
	--eval-iterations 400 \
	--output backend/models/legends-ppo
