# learnhub sandbox: the tutor's `bash` tool runs here, under gVisor (compose: runtime runsc). Build context: this dir.
FROM python:3.12-slim
RUN pip install --no-cache-dir numpy matplotlib sympy \
    && useradd --uid 1000 --create-home sandbox \
    && python -c "import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot"
COPY runner.py /opt/runner.py
USER 1000:1000
ENV PYTHONUNBUFFERED=1 MPLBACKEND=Agg
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health', timeout=4)"
CMD ["python", "/opt/runner.py"]
