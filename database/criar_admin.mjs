import '../src/config/env.js';
import { getDatabase, fecharDatabase } from '../src/config/database.js';
import { gerarHashSenha } from '../src/utils/senha.js';
import { emailValido } from '../src/utils/validacao.js';

/**
 * Cria (ou redefine a senha de) um usuário ADMINISTRADOR, que pode estornar operações.
 *
 * Uso: npm run admin:criar -- <login> <senha> [email] [nome]
 * Ex.: npm run admin:criar -- admin "UmaSenhaForte!" admin@exemplo.com "Administrador"
 *
 * Bancos novos já trazem o usuário `admin` (senha 123456) no seed. Em bancos existentes,
 * a migração da Release 3 NÃO cria administrador automaticamente: use este script.
 */
const [login, senha, email = null, nome = 'Administrador do Sistema'] = process.argv.slice(2);

if (!login || !senha) {
  console.error('Uso: npm run admin:criar -- <login> <senha> [email] [nome]');
  process.exit(1);
}
if (senha.length < 6) {
  console.error('A senha deve ter pelo menos 6 caracteres.');
  process.exit(1);
}
const emailFinal = email ?? `${login}@moedaestudantil.local`;
if (!emailValido(emailFinal)) {
  console.error('E-mail inválido.');
  process.exit(1);
}

const db = getDatabase();
const existente = db.prepare('SELECT id, tipo FROM usuarios WHERE login = ?').get(login);

if (existente && existente.tipo !== 'ADMIN') {
  console.error(`O login "${login}" já pertence a um usuário do tipo ${existente.tipo}. Escolha outro login.`);
  fecharDatabase();
  process.exit(1);
}

if (existente) {
  db.prepare('UPDATE usuarios SET senha_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
    gerarHashSenha(senha),
    existente.id
  );
  console.log(`Senha do administrador "${login}" (id ${existente.id}) redefinida.`);
} else {
  const id = db
    .prepare("INSERT INTO usuarios (nome, email, login, senha_hash, tipo) VALUES (?, ?, ?, ?, 'ADMIN')")
    .run(nome, emailFinal, login, gerarHashSenha(senha)).lastInsertRowid;
  console.log(`Administrador "${login}" criado (id ${id}).`);
}

fecharDatabase();
