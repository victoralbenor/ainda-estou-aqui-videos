# Ainda Estou Aqui Videos

Compartilhamento de tela em salas anônimas com até dez participantes, usando um SFU LiveKit auto-hospedado. Cada navegador publica uma tela e pode receber as outras nove. Interface em português, áudio de tela opcional, volume individual, grade, destaque, lado a lado, foco e tela cheia.

O navegador captura e codifica; LiveKit encaminha mídia codificada sem transcodificação, mixagem ou gravação. A criptografia de transporte termina no SFU: o operador do servidor faz parte da fronteira de confiança. A posse do link permite entrar; não há contas e o link pode ser repassado.

Perfis iniciais: Equilibrado até 1080p30, Texto até 1080p15 e Movimento até 720p60, todos com teto de vídeo de 4 Mbps. O teto não é uma taxa mínima. Áudio pode adicionar até 128 kbps. O navegador e a fonte escolhida determinam a captura real. Pare e compartilhe novamente para mudar o perfil. Captura e áudio do sistema variam por navegador, SO e superfície; nunca reproduzimos o áudio local capturado.

## Desenvolvimento local

Node 22.22.1 e npm; Docker Compose em Linux para o SFU. Estes endereços e credenciais são exclusivos para desenvolvimento na mesma máquina:

```sh
npm ci
cp .env.example .env
npm run build
docker compose -f compose.dev.yaml up -d livekit
npm start
```

Abra `http://localhost:3000`, crie a sala e copie seu link. Capture funciona em localhost; outros dispositivos precisam de HTTPS válido e candidatos SFU alcançáveis. A configuração de loopback não serve para uma rede física.

```sh
npm test
npm run test:integration
npx playwright install --with-deps chromium
npm run test:browser
```

Os testes de integração e navegador exigem o SFU local acima. As fixtures sintéticas pertencem somente aos testes. Elas não validam o seletor real de captura, áudio do sistema, aceleração GPU ou capacidade em dez dispositivos.

Em uma representação a 4 Mbps, o modelo de carga é aproximadamente 4 Mbps de upload e 36 Mbps de download por participante; 40 Mbps de entrada e 360 Mbps de saída no SFU, antes de áudio, reparos e overhead. Não é capacidade medida. A adaptação e o simulcast permanecem desativados até a validação da qualidade base.

Veja [implantação e rollback](docs/DEPLOYMENT.md), [resultados e limitações](docs/VALIDATION.md) e [procedimentos de benchmark](docs/BENCHMARK_RUNBOOK.md). Nenhuma implantação ou mudança de DNS é realizada pelo build.
