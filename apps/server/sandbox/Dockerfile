# learnhub sandbox: the tutor's `bash` tool and the notebooks' marimo kernels run here, under gVisor (compose: runtime
# runsc). Build context: this dir.
FROM python:3.12-slim
# PyTorch from the CPU wheel index (no CUDA libraries); torch_geometric without its compiled extras (pure python)
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.15.0 \
    && pip install --no-cache-dir \
        numpy==2.5.5 matplotlib==3.11.2 sympy==1.14.0 pandas==3.1.2 scipy==1.18.1 scikit-learn==1.10.0 \
        networkx==3.7 torch_geometric==2.8.1 marimo==0.26.1 \
    && useradd --uid 1000 --create-home sandbox \
    && mkdir -p /data && chown 1000:1000 /data \
    && python -c "import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot" \
    && python -c "import torch, torch_geometric, sklearn, scipy, pandas, networkx, marimo"
COPY runner.py notebooks.py /opt/
USER 1000:1000
ENV PYTHONUNBUFFERED=1 MPLBACKEND=Agg
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health', timeout=4)"
CMD ["python", "/opt/runner.py"]
