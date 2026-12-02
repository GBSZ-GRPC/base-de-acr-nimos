-- Área provisória independente do catálogo publicado.
CREATE TABLE IF NOT EXISTS importacao_pdf_lotes (
 id CHAR(36) PRIMARY KEY,
 pdf_sha256 CHAR(64) NOT NULL,
 codigo_caderno VARCHAR(30) NOT NULL,
 nome_caderno VARCHAR(255) NOT NULL,
 versao VARCHAR(50) NOT NULL,
 total_paginas INT UNSIGNED NOT NULL,
 estado ENUM('rascunho','validado') NOT NULL DEFAULT 'rascunho',
 manifesto JSON NOT NULL,
 revisao INT UNSIGNED NOT NULL DEFAULT 1,
 criado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 atualizado_em TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 UNIQUE KEY lote_fonte (pdf_sha256,codigo_caderno,versao)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS importacao_pdf_itens (
 lote_id CHAR(36) NOT NULL,
 item_id VARCHAR(100) NOT NULL,
 acronimo VARCHAR(191) NOT NULL,
 pagina INT UNSIGNED NOT NULL,
 dados JSON NOT NULL,
 PRIMARY KEY(lote_id,item_id),
 CONSTRAINT importacao_item_lote_fk FOREIGN KEY(lote_id) REFERENCES importacao_pdf_lotes(id)
) ENGINE=InnoDB;

-- A definição pertence à combinação de sigla, caderno e versão.
-- Reservada para a publicação do piloto; não altera a tabela acronimos atual.
CREATE TABLE IF NOT EXISTS acronimo_definicoes (
 id CHAR(36) PRIMARY KEY,
 acronimo_id VARCHAR(191) NOT NULL,
 caderno_id CHAR(36) NOT NULL,
 lote_id CHAR(36) NOT NULL,
 dados JSON NOT NULL,
 revisao INT UNSIGNED NOT NULL DEFAULT 1,
 UNIQUE KEY definicao_contexto(acronimo_id,caderno_id),
 FOREIGN KEY(acronimo_id) REFERENCES acronimos(id),
 FOREIGN KEY(caderno_id) REFERENCES cadernos(id),
 FOREIGN KEY(lote_id) REFERENCES importacao_pdf_lotes(id)
) ENGINE=InnoDB;
