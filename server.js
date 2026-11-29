const express = require("express");
const fs = require("fs");
const path = require("path");
const PDFDocument = require("pdfkit");

const app = express();
const PORT = process.env.PORT || 3030;
const ADMIN_SECRET = "extensao2026";

const BASE_DATA_DIR = process.env.VERCEL ? "/tmp" : __dirname;
const DB_FILE = path.join(BASE_DATA_DIR, "dados_participacoes.json");
const PDF_DIR = path.join(BASE_DATA_DIR, "diplomas_pdf");

if (!fs.existsSync(PDF_DIR)) {
  fs.mkdirSync(PDF_DIR, { recursive: true });
}

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// =========================================================================
// CAMADA DE PERSISTÊNCIA (NUVEM UPSTASH REDIS NA VERCEL OU ARQUIVO LOCAL)
// =========================================================================
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const REDIS_KEY = "escudo_digital_db_v1";

const DEFAULT_DB = {
  tentativas: [],
  diplomas: [],
  avaliacoes: [],
  checklists: []
};

async function readDatabase() {
  // Se estiver na Vercel com Upstash configurado, lê da nuvem
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    try {
      const resp = await fetch(`${UPSTASH_URL}/get/${REDIS_KEY}`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
      });
      const data = await resp.json();
      if (data && data.result) {
        return { ...DEFAULT_DB, ...JSON.parse(data.result) };
      }
      return { ...DEFAULT_DB };
    } catch (err) {
      console.error("Erro ao ler Upstash:", err);
    }
  }

  // Fallback para arquivo JSON local
  try {
    if (!fs.existsSync(DB_FILE)) {
      fs.writeFileSync(DB_FILE, JSON.stringify(DEFAULT_DB, null, 2), "utf-8");
      return { ...DEFAULT_DB };
    }
    return { ...DEFAULT_DB, ...JSON.parse(fs.readFileSync(DB_FILE, "utf-8")) };
  } catch (err) {
    return { ...DEFAULT_DB };
  }
}

async function writeDatabase(db) {
  // Grava na nuvem se estiver na Vercel com Upstash
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    try {
      await fetch(UPSTASH_URL, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${UPSTASH_TOKEN}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(["SET", REDIS_KEY, JSON.stringify(db)])
        });
    } catch (err) {
      console.error("Erro ao gravar Upstash:", err);
    }
  }

  // Grava também no arquivo local
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), "utf-8");
  } catch (_) {}
}

// =========================================================================
// GERAÇÃO DE PDF DO DIPLOMA
// =========================================================================
function gerarArquivoDiplomaPDF(diploma) {
  return new Promise((resolve, reject) => {
    const filePath = path.join(PDF_DIR, `${diploma.codigo}.pdf`);
    if (fs.existsSync(filePath)) return resolve(filePath);

    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 40 });
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);

    doc.lineWidth(4).strokeColor("#1e293b").rect(25, 25, doc.page.width - 50, doc.page.height - 50).stroke();
    doc.lineWidth(1.5).strokeColor("#b45309").rect(33, 33, doc.page.width - 66, doc.page.height - 66).stroke();

    doc.moveDown(2);
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#b45309")
       .text("PROJETO DE EXTENSÃO UNIVERSITÁRIA • INCLUSÃO E CIDADANIA DIGITAL", { align: "center" });

    doc.moveDown(0.8);
    doc.font("Times-Bold").fontSize(32).fillColor("#0f172a")
       .text("CERTIFICADO DE CONCLUSÃO", { align: "center" });

    doc.moveDown(1.2);
    doc.font("Helvetica").fontSize(13).fillColor("#475569")
       .text("Certificamos, para os devidos fins, que", { align: "center" });

    doc.moveDown(0.8);
    doc.font("Times-BoldItalic").fontSize(26).fillColor("#065f46")
       .text(diploma.nome, { align: "center" });

    if (diploma.documento) {
      doc.moveDown(0.3);
      doc.font("Helvetica").fontSize(11).fillColor("#64748b")
         .text(`Documento / Localidade: ${diploma.documento}`, { align: "center" });
    }

    doc.moveDown(1.2);
    doc.font("Helvetica").fontSize(13).fillColor("#334155")
       .text(
         `concluiu com êxito o programa interativo Escudo Digital: Prevenção contra Golpes Virtuais e Engenharia Social, obtendo aproveitamento de ${diploma.nota},0 / 10,0 na avaliação prática de segurança da informação, com carga horária equivalente a 2 horas.`,
         75,
         doc.y,
         { align: "center", width: doc.page.width - 150, lineGap: 4 }
       );

    const footerY = doc.page.height - 115;
    doc.moveTo(75, footerY - 15).lineTo(doc.page.width - 75, footerY - 15).lineWidth(0.5).strokeColor("#cbd5e1").stroke();

    doc.font("Helvetica-Bold").fontSize(10).fillColor("#1e293b")
       .text(`Emitido em ${diploma.dataEmissao}`, 75, footerY);
    doc.font("Helvetica").fontSize(10).fillColor("#475569")
       .text(`Código de Autenticação (2ª Via): ${diploma.codigo}`, 75, footerY + 16);

    doc.moveTo(doc.page.width - 295, footerY + 10).lineTo(doc.page.width - 75, footerY + 10).lineWidth(1).strokeColor("#64748b").stroke();
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#1e293b")
       .text("Coordenação do Projeto", doc.page.width - 295, footerY + 15, { width: 220, align: "center" });
    doc.font("Helvetica").fontSize(9).fillColor("#64748b")
       .text("Ciência da Computação • Extensão Comunitária", doc.page.width - 295, footerY + 29, { width: 220, align: "center" });

    doc.end();
    stream.on("finish", () => resolve(filePath));
    stream.on("error", reject);
  });
}

// =========================================================================
// ROTAS DA API
// =========================================================================

// 1. Registra prova (aprovado ou reprovado)
app.post("/api/registrar-prova", async (req, res) => {
  const { tentativaId, nota, totalQuestoes, status, detalhesRespostas } = req.body;
  const db = await readDatabase();

  if (tentativaId && db.tentativas.some((t) => t.tentativaId === tentativaId)) {
    return res.status(200).json({ ok: true, duplicado: true });
  }

  db.tentativas.push({
    tentativaId: tentativaId || String(Date.now()),
    dataHora: new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    nota: Number(nota),
    totalQuestoes: Number(totalQuestoes) || 10,
    status,
    resumoQuestoes: detalhesRespostas || []
  });

  await writeDatabase(db);
  res.status(200).json({ ok: true });
});

// 2. Registra diploma único
app.post("/api/registrar-diploma", async (req, res) => {
  const { tentativaId, nome, documento, nota } = req.body;
  if (!nome || !nome.trim()) {
    return res.status(400).json({ error: "Nome completo é obrigatório." });
  }

  const db = await readDatabase();
  const nomeLimpo = nome.trim();

  const existente = db.diplomas.find(
    (d) => (tentativaId && d.tentativaId === tentativaId) ||
           (d.nome.toLowerCase() === nomeLimpo.toLowerCase() && Number(d.nota) === Number(nota) &&
            (Date.now() - new Date(d.timestamp).getTime()) < 5 * 60 * 1000)
  );

  if (existente) {
    await gerarArquivoDiplomaPDF(existente);
    return res.status(200).json({ ok: true, diploma: existente, pdfUrl: `/api/diploma-pdf/${existente.codigo}` });
  }

  const codigo = "ESC-" + Math.random().toString(36).substring(2, 8).toUpperCase();
  const dataEmissao = new Date().toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    timeZone: "America/Sao_Paulo"
  });

  const novoDiploma = {
    tentativaId: tentativaId || null,
    codigo,
    nome: nomeLimpo,
    documento: documento ? documento.trim() : "",
    nota: Number(nota),
    dataEmissao,
    pdfArquivo: `${codigo}.pdf`,
    timestamp: new Date().toISOString()
  };

  await gerarArquivoDiplomaPDF(novoDiploma);
  db.diplomas.push(novoDiploma);
  await writeDatabase(db);

  res.status(200).json({ ok: true, diploma: novoDiploma, pdfUrl: `/api/diploma-pdf/${codigo}` });
});

// 3. NOVO: Salva o progresso do Checklist de Blindagem Rápida
app.post("/api/registrar-checklist", async (req, res) => {
  const { sessaoId, itensMarcados, percentual } = req.body;
  const db = await readDatabase();

  const idx = db.checklists.findIndex((c) => c.sessaoId === sessaoId);
  const registro = {
    sessaoId: sessaoId || String(Date.now()),
    dataHora: new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    itensMarcados: itensMarcados || [],
    percentual: Number(percentual) || 0
  };

  if (idx >= 0) {
    db.checklists[idx] = registro;
  } else {
    db.checklists.push(registro);
  }

  await writeDatabase(db);
  res.status(200).json({ ok: true });
});

// 4. NOVO: Salva a Avaliação Comunitária e Depoimentos
app.post("/api/registrar-avaliacao", async (req, res) => {
  const { nome, avaliacao, comentario, notaObtida } = req.body;
  if (!comentario || !comentario.trim()) {
    return res.status(400).json({ error: "Comentário obrigatório." });
  }

  const db = await readDatabase();
  db.avaliacoes.push({
    id: Date.now(),
    dataHora: new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    nome: (nome || "Participante da Comunidade").trim(),
    avaliacao: avaliacao || "",
    comentario: comentario.trim(),
    notaObtida: notaObtida ?? null
  });

  await writeDatabase(db);
  res.status(200).json({ ok: true });
});

// 5. Download/Visualização do PDF (1ª e 2ª via — reconstrói o PDF na hora se necessário)
app.get("/api/diploma-pdf/:codigo", async (req, res) => {
  const codigo = req.params.codigo.trim().toUpperCase();
  const db = await readDatabase();
  const diploma = db.diplomas.find((d) => d.codigo === codigo);

  if (!diploma) {
    return res.status(404).send("Certificado não encontrado.");
  }

  const filePath = await gerarArquivoDiplomaPDF(diploma);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="Certificado_${diploma.codigo}.pdf"`);
  fs.createReadStream(filePath).pipe(res);
});

// 6. Consulta de 2ª via por Código ou Nome
app.get("/api/segunda-via", async (req, res) => {
  const termo = (req.query.busca || "").trim().toLowerCase();
  if (!termo || termo.length < 3) {
    return res.status(400).json({ error: "Informe o código (ex: ESC-XXXXXX) ou seu nome." });
  }

  const db = await readDatabase();
  const encontrado = [...db.diplomas].reverse().find(
    (d) =>
      d.codigo.toLowerCase() === termo ||
      d.nome.toLowerCase() === termo ||
      d.nome.toLowerCase().includes(termo)
  );

  if (!encontrado) {
    return res.status(404).json({ error: "Nenhum certificado encontrado com esse código ou nome." });
  }

  await gerarArquivoDiplomaPDF(encontrado);
  res.json({ ok: true, diploma: encontrado, pdfUrl: `/api/diploma-pdf/${encontrado.codigo}` });
});

// =========================================================================
// ROTAS ADMINISTRATIVAS PARA VOCÊ ACESSAR NA VERCEL OU LOCALMENTE
// =========================================================================

// Exporta planilha CSV completa (Provas, Diplomas, Avaliações e Checklists)
app.get("/admin/exportar-csv", async (req, res) => {
  if (req.query.chave !== ADMIN_SECRET) return res.status(403).send("Acesso negado.");

  const db = await readDatabase();
  let csv = "CATEGORIA;DATA_HORA;NOME;DOCUMENTO_OU_AVALIACAO;NOTA_OU_PERCENTUAL;STATUS_OU_COMENTARIO;CODIGO_DIPLOMA\n";

  db.tentativas.forEach((t) => {
    csv += `PROVA;${t.dataHora};N/A;N/A;${t.nota}/10;${t.status};-\n`;
  });

  db.diplomas.forEach((d) => {
    csv += `DIPLOMA;${d.dataEmissao};"${d.nome}";"${d.documento || "Não informado"}";${d.nota}/10;APROVADO;${d.codigo}\n`;
  });

  db.avaliacoes.forEach((a) => {
    const comentLimpo = a.comentario.replace(/"/g, "'").replace(/\n/g, " ");
    csv += `AVALIACAO;${a.dataHora};"${a.nome}";"${a.avaliacao}";${a.notaObtida ?? "-"};"${comentLimpo}";-\n`;
  });

  db.checklists.forEach((c) => {
    csv += `CHECKLIST;${c.dataHora};Sessão ${c.sessaoId};"${c.itensMarcados.join(" | ")}";${c.percentual}%;CONCLUIDO;-\n`;
  });

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=relatorio_completo_extensao.csv");
  res.send("\uFEFF" + csv);
});

// Painel JSON com todos os números e depoimentos
app.get("/admin/resumo", async (req, res) => {
  if (req.query.chave !== ADMIN_SECRET) return res.status(403).json({ error: "Acesso negado." });

  const db = await readDatabase();
  const totalProvas = db.tentativas.length;
  const aprovados = db.tentativas.filter((t) => t.status === "APROVADO").length;

  res.json({
    armazenamento: UPSTASH_URL ? "Nuvem (Upstash Redis)" : "Arquivo Local (dados_participacoes.json)",
    estatisticas: {
      totalTentativas: totalProvas,
      aprovados,
      reprovados: totalProvas - aprovados,
      totalDiplomasUnicos: db.diplomas.length,
      totalAvaliacoesRecebidas: db.avaliacoes.length,
      totalChecklistsPreenchidos: db.checklists.length
    },
    avaliacoesComunitarias: db.avaliacoes,
    diplomasEmitidos: db.diplomas,
    checklists: db.checklists,
    tentativas: db.tentativas
  });
});

app.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});