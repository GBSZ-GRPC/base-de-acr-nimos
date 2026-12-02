import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
const read = (name: string) => readFileSync(`dist/${name}`, 'utf8');
const rows = [
  {id:'a',acronimo:'G',nome_extenso:'Geração',descricao:'Geração do conjunto de usinas',tipo:'Calculado',formula_latex:'G=1'},
  {id:'s',acronimo:'12M',nome_extenso:'Meses',descricao:'conjunto de meses',categoria:'Conjunto',tipo:'Entrada'},
  {id:'old',acronimo:'3_R_FCCEAR',nome_extenso:'Meses',descricao:'“3_R_FCCEAR” é a Conjunto de meses'},
];
beforeEach(() => {
  document.body.innerHTML = read('index.html').split('<body>')[1]!.split('</body>')[0]!;
  new Function(read('record-groups.js'))();
});
describe('Separação dos conjuntos na consulta e manutenção', () => {
  it('reconhece categorias, tipos e importações antigas sem confundir descrições comuns', () => {
    const groups = (window as any).RecordGroups;
    expect(rows.map(groups.isSet)).toEqual([false,true,true]);
    expect(groups.isSet({tipo:'Conjunto',descricao:'Intervalo'})).toBe(true);
  });
  it('mantém listas exclusivas e considera a definição do caderno selecionado', () => {
    const app = new Function(read('app.js').replace(/initialize\(\);\s*$/, '') + ';return {state,applyFilters};')();
    app.state.records = rows;
    app.applyFilters();
    expect(app.state.filtered.map((r:any)=>r.id)).toEqual(['a']);
    app.state.group='sets';app.applyFilters();
    expect(app.state.filtered.map((r:any)=>r.id)).toEqual(['s','old']);
    expect(document.querySelector('[data-catalog-group="sets"]')?.getAttribute('aria-pressed')).toBe('true');
    app.state.records=[{...rows[0],cadernos:[{codigo:'19',titulo:'MCSD',versao:'2026.1.0'}],definicoes_cadernos:[{codigo_caderno:'19',caderno_origem:'MCSD',versao_regra:'2026.1.0',categoria:'Conjunto'}]}];
    app.state.filters.notebook='19 — MCSD';app.applyFilters();
    expect(app.state.filtered).toHaveLength(1);
  });
  it('separa tabela, totais e padrão do formulário na manutenção', () => {
    const source=read('maintenance.js').replace(/  if \(window\.AcronymApp\?\.getRecords\(\)\.length\) start\(\);[\s\S]*?\}\)\(\);\s*$/, '  return {maintenanceState,renderMaintenance,filteredRecords,fillForm};\n})();');
    const admin=new Function('return '+source)();
    admin.maintenanceState.records=rows;
    admin.renderMaintenance();expect(admin.filteredRecords().map((r:any)=>r.id)).toEqual(['a']);
    admin.maintenanceState.group='sets';admin.renderMaintenance();
    expect(admin.filteredRecords().map((r:any)=>r.id)).toEqual(['s','old']);
    expect(document.getElementById('metric-total')?.textContent).toBe('2');
    expect(document.getElementById('new-acronym')?.textContent).toContain('Novo conjunto');
    admin.fillForm(null);
    expect((document.querySelector('[name="tipo"]') as HTMLSelectElement).value).toBe('Conjunto');
    expect((document.querySelector('[name="categoria"]') as HTMLInputElement).value).toBe('Conjunto');
    (document.getElementById('maintenance-search') as HTMLInputElement).value='Geração';
    expect(admin.filteredRecords()).toHaveLength(0);
  });
});

