-- Esquema inicial da cópia MariaDB do Localizador de Acrônimos CCEE.
-- Requer MariaDB 10.6+. Aplicar em banco novo; não altera o Supabase atual.

CREATE DATABASE IF NOT EXISTS localizador_ccee
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE localizador_ccee;

CREATE TABLE IF NOT EXISTS usuarios (
  id CHAR(36) PRIMARY KEY,
  email VARCHAR(320) NOT NULL,
  senha_hash VARCHAR(255) NOT NULL,
  papel ENUM('admin','editor','leitor') NOT NULL DEFAULT 'leitor',
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  atualizado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY usuarios_email_uidx (email)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS cadernos (
  id CHAR(36) PRIMARY KEY,
  codigo VARCHAR(30) NOT NULL,
  nome VARCHAR(255) NOT NULL,
  versao VARCHAR(50) NOT NULL,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY cadernos_codigo_versao_uidx (codigo, versao)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS acronimos (
  id VARCHAR(191) PRIMARY KEY,
  acronimo VARCHAR(191) NOT NULL,
  payload JSON NOT NULL,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  atualizado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  atualizado_por CHAR(36) NULL,
  UNIQUE KEY acronimos_acronimo_uidx (acronimo),
  KEY acronimos_ativo_sigla_idx (ativo, acronimo),
  KEY acronimos_atualizado_por_idx (atualizado_por),
  CONSTRAINT acronimos_usuario_fk FOREIGN KEY (atualizado_por) REFERENCES usuarios(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS acronimo_caderno (
  acronimo_id VARCHAR(191) NOT NULL,
  caderno_id CHAR(36) NOT NULL,
  numero_linha VARCHAR(40) NULL,
  fornecedor VARCHAR(100) NULL,
  criado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (acronimo_id, caderno_id),
  KEY acronimo_caderno_caderno_idx (caderno_id, acronimo_id),
  CONSTRAINT ac_acronimo_fk FOREIGN KEY (acronimo_id) REFERENCES acronimos(id) ON DELETE CASCADE,
  CONSTRAINT ac_caderno_fk FOREIGN KEY (caderno_id) REFERENCES cadernos(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS documentos (
  id CHAR(36) PRIMARY KEY,
  titulo VARCHAR(500) NOT NULL,
  conteudo JSON NOT NULL,
  pasta_id CHAR(36) NULL,
  status ENUM('rascunho','publicado') NOT NULL DEFAULT 'rascunho',
  schema_version INT UNSIGNED NOT NULL DEFAULT 1,
  versao_atual INT UNSIGNED NOT NULL DEFAULT 0,
  lock_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  autor_id CHAR(36) NULL,
  atualizado_por CHAR(36) NULL,
  criado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  atualizado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  excluido_em TIMESTAMP(3) NULL,
  KEY documentos_lista_idx (excluido_em, atualizado_em),
  KEY documentos_autor_idx (autor_id),
  CONSTRAINT documentos_autor_fk FOREIGN KEY (autor_id) REFERENCES usuarios(id) ON DELETE SET NULL,
  CONSTRAINT documentos_editor_fk FOREIGN KEY (atualizado_por) REFERENCES usuarios(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS documento_permissoes (
  documento_id CHAR(36) NOT NULL,
  usuario_id CHAR(36) NOT NULL,
  permissao ENUM('leitor','editor','publicador') NOT NULL DEFAULT 'leitor',
  criado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (documento_id, usuario_id),
  KEY documento_permissoes_usuario_idx (usuario_id, documento_id),
  CONSTRAINT dp_documento_fk FOREIGN KEY (documento_id) REFERENCES documentos(id) ON DELETE CASCADE,
  CONSTRAINT dp_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS documento_versoes (
  id CHAR(36) PRIMARY KEY,
  documento_id CHAR(36) NOT NULL,
  numero INT UNSIGNED NOT NULL,
  titulo VARCHAR(500) NOT NULL,
  conteudo JSON NOT NULL,
  schema_version INT UNSIGNED NOT NULL DEFAULT 1,
  snapshot_acronimos JSON NOT NULL,
  tipo ENUM('checkpoint','publicacao','restauracao') NOT NULL DEFAULT 'checkpoint',
  motivo TEXT NULL,
  criado_por CHAR(36) NULL,
  criado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY documento_versoes_numero_uidx (documento_id, numero),
  CONSTRAINT dv_documento_fk FOREIGN KEY (documento_id) REFERENCES documentos(id) ON DELETE CASCADE,
  CONSTRAINT dv_usuario_fk FOREIGN KEY (criado_por) REFERENCES usuarios(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS documento_acronimos (
  documento_id CHAR(36) NOT NULL,
  acronimo_id VARCHAR(191) NOT NULL,
  quantidade_ocorrencias INT UNSIGNED NOT NULL DEFAULT 1,
  atualizado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (documento_id, acronimo_id),
  KEY documento_acronimos_acronimo_idx (acronimo_id, documento_id),
  CONSTRAINT da_documento_fk FOREIGN KEY (documento_id) REFERENCES documentos(id) ON DELETE CASCADE,
  CONSTRAINT da_acronimo_fk FOREIGN KEY (acronimo_id) REFERENCES acronimos(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS documento_anexos (
  id CHAR(36) PRIMARY KEY,
  documento_id CHAR(36) NOT NULL,
  caminho VARCHAR(1024) NOT NULL,
  tipo VARCHAR(100) NOT NULL,
  tamanho BIGINT UNSIGNED NOT NULL,
  sha256 CHAR(64) NULL,
  texto_alternativo VARCHAR(1000) NULL,
  legenda VARCHAR(1000) NULL,
  criado_por CHAR(36) NULL,
  criado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  excluido_em TIMESTAMP(3) NULL,
  KEY documento_anexos_documento_idx (documento_id, excluido_em),
  CONSTRAINT dan_documento_fk FOREIGN KEY (documento_id) REFERENCES documentos(id) ON DELETE CASCADE,
  CONSTRAINT dan_usuario_fk FOREIGN KEY (criado_por) REFERENCES usuarios(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS acronimos_auditoria (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  acronimo_id VARCHAR(191) NOT NULL,
  acao ENUM('INSERT','UPDATE','DELETE') NOT NULL,
  antes JSON NULL,
  depois JSON NULL,
  alterado_por CHAR(36) NULL,
  alterado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY acronimos_auditoria_id_data_idx (acronimo_id, alterado_em),
  CONSTRAINT aa_usuario_fk FOREIGN KEY (alterado_por) REFERENCES usuarios(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Views estáveis, somente de leitura, para integrações via MariaDB ODBC.
CREATE OR REPLACE VIEW api_v1_cadernos AS
SELECT id,codigo,nome,versao,ativo,criado_em
FROM cadernos
WHERE ativo=TRUE;

CREATE OR REPLACE VIEW api_v1_acronimos AS
SELECT id,acronimo,
  JSON_UNQUOTE(JSON_EXTRACT(payload,'$.nome_extenso')) AS nome_extenso,
  JSON_UNQUOTE(JSON_EXTRACT(payload,'$.descricao')) AS descricao,
  JSON_UNQUOTE(JSON_EXTRACT(payload,'$.tipo')) AS tipo,
  JSON_UNQUOTE(JSON_EXTRACT(payload,'$.categoria')) AS categoria,
  JSON_UNQUOTE(JSON_EXTRACT(payload,'$.assunto')) AS assunto,
  JSON_UNQUOTE(JSON_EXTRACT(payload,'$.unidade')) AS unidade,
  JSON_EXTRACT(payload,'$.dimensoes') AS dimensoes,
  JSON_UNQUOTE(JSON_EXTRACT(payload,'$.formula_latex')) AS formula_latex,
  JSON_UNQUOTE(JSON_EXTRACT(payload,'$.texto_linha_comando')) AS texto_linha_comando,
  JSON_UNQUOTE(JSON_EXTRACT(payload,'$.numero_linha_comando')) AS numero_linha_comando,
  JSON_EXTRACT(payload,'$.linhas_comando') AS linhas_comando,
  JSON_EXTRACT(payload,'$.acronimos_usados_equacao') AS acronimos_usados_equacao,
  payload,ativo,criado_em,atualizado_em
FROM acronimos
WHERE ativo=TRUE;

CREATE OR REPLACE VIEW api_v1_acronimos_cadernos AS
SELECT a.id AS acronimo_id,a.acronimo,c.id AS caderno_id,c.codigo AS codigo_caderno,
  c.nome AS titulo_caderno,c.versao AS versao_caderno,ac.numero_linha,ac.fornecedor,
  a.payload AS acronimo_payload
FROM acronimo_caderno ac
JOIN acronimos a ON a.id=ac.acronimo_id AND a.ativo=TRUE
JOIN cadernos c ON c.id=ac.caderno_id AND c.ativo=TRUE;
