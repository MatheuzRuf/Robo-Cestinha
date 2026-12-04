from app.core import config


def test_default_max_simulation_iterations_is_positive():
    assert config.settings.max_simulation_iterations >= 1


def test_max_simulation_iterations_reads_environment_override(monkeypatch):
    monkeypatch.setenv("MAX_SIMULATION_ITERATIONS", "500")
    assert config.load_settings().max_simulation_iterations == 500


def test_legends_model_path_defaults_to_repository_model(monkeypatch):
    monkeypatch.delenv("LEGENDS_MODEL_PATH", raising=False)
    assert config.load_settings().legends_model_path == str(
        config._DEFAULT_LEGENDS_MODEL_PATH
    )
