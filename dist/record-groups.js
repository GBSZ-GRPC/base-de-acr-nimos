// Shared classification for consultation and maintenance, including legacy imports.
window.RecordGroups = {
  isSet(record) {
    const norm = value => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    if ([record.tipo, record.categoria].some(value => norm(value) === "conjunto")) return true;
    return [record.descricao, record.nome_extenso].some(value => /^(?:[“"].*?[”"]\s*(?:e|corresponde a|representa)\s*)?(?:o |a |um )?conjunto\b/.test(norm(value)));
  },
  matches(record, group) { return this.isSet(record) === (group === "sets"); }
};
