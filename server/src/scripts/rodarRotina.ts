// Executa a rotina diária manualmente: npm run rotina
import { pool } from "../db/index.js";
import { executarRotinaDiaria } from "../services/rotinaDiaria.js";

executarRotinaDiaria()
  .then((r) => console.log(JSON.stringify(r, null, 2)))
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
