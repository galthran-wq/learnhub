# learnhub egress proxy: the sandbox's way to the internet (proxy.py). Build context: this dir.
FROM python:3.12-slim
COPY proxy.py /opt/proxy.py
USER 65534:65534
ENV PYTHONUNBUFFERED=1
EXPOSE 3128
HEALTHCHECK --interval=30s --timeout=5s \
    CMD python -c "import socket; socket.create_connection(('127.0.0.1', 3128), 3).close()"
CMD ["python", "-I", "/opt/proxy.py"]
