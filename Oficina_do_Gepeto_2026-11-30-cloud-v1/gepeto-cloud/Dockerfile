FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/public \
    OUTPUTS_DIR=/app/outputs \
    DATA_DIR=/app/data

COPY gepeto-cloud/server.js /app/server.js
COPY gepeto-cloud/package.json /app/package.json
COPY alado-web /app/public
COPY outputs/allocation_scenarios_2027_1/Cenario_1_Alocacao_Docente_2027_1.xlsx /app/outputs/allocation_scenarios_2027_1/
COPY outputs/allocation_scenarios_2027_1/Cenario_2_Alocacao_Docente_2027_1.xlsx /app/outputs/allocation_scenarios_2027_1/
COPY outputs/allocation_scenarios_2027_1/Cenario_3_Alocacao_Docente_2027_1.xlsx /app/outputs/allocation_scenarios_2027_1/
COPY outputs/allocation_scenarios_2027_1/Cenario_4_Alocacao_Coordenacao_2027_1.xlsx /app/outputs/allocation_scenarios_2027_1/
COPY outputs/celso_mediano_2027_1/index.html outputs/celso_mediano_2027_1/Comparativo_Classico_Mediano_Drastico_2027_1.xlsx outputs/celso_mediano_2027_1/Relatorio_Classico_Mediano_Drastico_2027_1.pdf outputs/celso_mediano_2027_1/comparacao.png outputs/celso_mediano_2027_1/docentes.png /app/outputs/celso_mediano_2027_1/
COPY outputs/cenarios_orcamento_2027_1/20261028/relatorio_consolidado.html outputs/cenarios_orcamento_2027_1/20261028/relatorio_cenario_misto_s7.html outputs/cenarios_orcamento_2027_1/20261028/agendas_simuladas.json outputs/cenarios_orcamento_2027_1/20261028/simulacoes.json outputs/cenarios_orcamento_2027_1/20261028/consolidado_unidades.csv outputs/cenarios_orcamento_2027_1/20261028/memoria_movimentos.csv outputs/cenarios_orcamento_2027_1/20261028/mudancas_s6_s7.csv outputs/cenarios_orcamento_2027_1/20261028/validacao_qualidade_s6_s7.json outputs/cenarios_orcamento_2027_1/20261028/validacao.json /app/outputs/cenarios_orcamento_2027_1/20261028/

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 8080
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
