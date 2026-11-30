# Oficina do Gepeto — aplicação compartilhada

Esta pasta transforma a versão estática em uma aplicação web executável. Os arquivos volumosos são servidos separadamente e as alterações manuais do cenário 4 são gravadas em um banco SQLite central, com revisão, auditoria append-only e bloqueio de sobrescrita concorrente.

## O que já é compartilhado

- indicação de professor em turma sem docente;
- substituição de professor já indicado;
- responsável, justificativa, alertas e professor anterior;
- recálculo de CH, perda, aumento, CH zerada, cobertura e resilição;
- desfazer e reiniciar sem apagar o histórico de comandos;
- sincronização automática a cada 15 segundos e botão **Sincronizar agora**;
- bloqueio HTTP 409 quando duas pessoas tentam salvar sobre a mesma revisão.

As bases de oferta, docentes e horários continuam versionadas e somente para leitura. O horário oficial não é modificado por esta aplicação.

## Executar no Windows para teste

Requer Node.js 24 ou superior.

```powershell
cd "C:\Users\wagne\Documents\ALADO e OFERTA\gepeto-cloud"
.\INICIAR_LOCAL.ps1 -Usuario gestor -Senha "uma-senha-forte"
```

Depois, abra `http://localhost:8080`. Todas as pessoas que acessarem esse mesmo servidor verão as mesmas alterações.

## Hospedar em nuvem

A aplicação está pronta para um serviço que execute contêineres Docker.

1. Defina o diretório de construção como a raiz `ALADO e OFERTA`.
2. Use `gepeto-cloud/Dockerfile`.
3. Exponha a porta `8080`.
4. Monte um disco persistente em `/app/data`.
5. Configure `APP_USERS_JSON` com uma conta por pessoa, por exemplo `{"wagner":"senha-1","coord-betim":"senha-2"}`.
6. Mantenha somente **uma réplica** da aplicação nesta versão.
7. Ative HTTPS no provedor e restrinja o acesso ao ambiente institucional.

Para execução com Docker Compose, copie `.env.example` para `.env`, troque as senhas e execute:

```text
docker compose -f gepeto-cloud/docker-compose.yml up -d --build
```

## Persistência e concorrência

O arquivo `/app/data/gepeto.sqlite` é o banco central. O modo WAL permite vários usuários simultâneos dentro da mesma instância. Cada comando recebe uma revisão crescente. Se outra pessoa salvar antes, a segunda edição é recusada e a tela carrega a revisão mais recente para nova conferência.

O histórico registra comando, data, usuário autenticado, responsável informado, turma, professor anterior, novo professor e justificativa. `UNDO` e `RESET` acrescentam novos eventos; não removem a trilha anterior.

## Limites desta versão

- SQLite atende a edição simultânea em uma única instância; múltiplas réplicas exigem migração do repositório de eventos para PostgreSQL.
- A autenticação integrada é HTTP Basic. Em produção institucional, o caminho recomendado é substituir por login corporativo/SSO e perfis por campus.
- O disco persistente precisa de política de backup do provedor.
- As indicações continuam provisórias até aprovação e publicação institucional.

## Saúde da aplicação

`GET /api/health` retorna o estado do processo e do banco. O contêiner usa essa rota para o health check.
