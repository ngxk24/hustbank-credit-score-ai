FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000

WORKDIR /app

# libgomp1 is required by XGBoost OpenMP runtime on Debian slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements-deploy.txt .
RUN pip install --no-cache-dir -r requirements-deploy.txt

COPY src/__init__.py ./src/__init__.py
COPY src/data_cleaning.py ./src/data_cleaning.py
COPY app/ ./app/
COPY external_data/bls_occupation_benchmarks.csv ./external_data/bls_occupation_benchmarks.csv
COPY external_data/macro_monthly_fred_2022.csv ./external_data/macro_monthly_fred_2022.csv
COPY outputs/models/champion_bundle.joblib ./outputs/models/champion_bundle.joblib
COPY outputs/models/model_metadata.json ./outputs/models/model_metadata.json
COPY outputs/models/holdout_sample_deploy.csv ./outputs/models/holdout_sample_deploy.csv
COPY outputs/sample_batch_50_dirty.csv ./outputs/sample_batch_50_dirty.csv
COPY outputs/figures/ ./outputs/figures/

EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]
