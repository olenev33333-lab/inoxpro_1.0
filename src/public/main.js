const benefits=[
  {t:'Долговечность', pts:['AISI 304. Срок службы до 15 лет.','Гарантия 5 лет на материал и соединения.']},
  {t:'Прочность', pts:['До 250 кг на полку.','Усиленные стойки и узлы.']},
  {t:'Гигиена', pts:['Гладкие поверхности, лёгкая мойка.','Соответствие общепиту и медицине.']},
  {t:'Скорость', pts:['Сборка за 10 минут, без инструмента.','Регулировка высоты полок.']},
  {t:'Сервис', pts:['Доставка по РФ, монтаж.','Паспорт изделия и маркировка.']},
  {t:'Экономика', pts:['Ниже стоимость владения за 5 лет.','Меньше простоев и брака.']},
];
document.getElementById('benefit-cards').innerHTML = benefits.map(b=>`
  <div class="card">
    <h3>${b.t}</h3>
    ${b.pts.map(p=>`<p class="muted"><span class="check">✓</span> ${p}</p>`).join('')}
  </div>`).join('');

const compare=[
  ['Материал','AISI 304','Оцинковка/краска'],
  ['Нагрузка на полку','До 250 кг','80–120 кг'],
  ['Срок службы','До 15 лет','3–5 лет'],
  ['Сборка','10 минут, без инструмента','40–60 минут, инструмент обязателен'],
  ['Гигиена','Гладкие поверхности','Пятна, ржавчина'],
  ['Стоимость владения (5 лет)','1× покупка','2–3× замены'],
];
document.getElementById('compare-body').innerHTML = compare.map(r=>`<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('');

async function loadCatalog(){
  try{
    const res = await fetch('/api/skus'); const data = await res.json();
    const grid = document.getElementById('catalog-grid');
    if (!Array.isArray(data) || !data.length){ grid.innerHTML = '<div class="muted">Каталог скоро обновится.</div>'; return; }
    grid.innerHTML = data.map(x=>`
      <article class="sku">
        <img src="${x.image || 'https://placehold.co/800x600/1f2430/f2f6ff?text='+encodeURIComponent(x.title)}" alt="${x.title}">
        <div class="body">
          <h3>${x.title}</h3>
          <div class="meta">${x.specs||''}</div>
          <div class="price">от ${Intl.NumberFormat('ru-RU').format(x.price)} ₽</div>
          <p class="muted">${x.description? x.description.slice(0,140)+'...' : ''}</p>
          <div style="margin-top:10px"><a class="btn" href="#contact">Заказать расчёт</a></div>
        </div>
      </article>`).join('');
  }catch(e){ console.warn(e); }
}
loadCatalog();

const cases=[
  {t:'Ресторан • кладовая 12 м²', pts:['Заменили три стандартных стеллажа на нерж систему.','Уборка быстрее на 20%, претензий СЭС — 0.','Окупаемость ~8 месяцев.']},
  {t:'Склад e-commerce • 60 м²', pts:['Нагрузка с 100 до 220 кг/полка.','Меньше повреждений и пересборок.','ROI ~12 месяцев.']},
];
document.getElementById('cases-wrap').innerHTML = cases.map(c=>`
  <div class="panel">
    <h3>${c.t}</h3>
    ${c.pts.map(p=>`<div class="bullet"><div class="dot"></div><div>${p}</div></div>`).join('')}
  </div>`).join('');

const form = document.getElementById('lead-form');
const statusEl = document.getElementById('lead-status');
form?.addEventListener('submit', async (e)=>{
  e.preventDefault();
  statusEl.textContent = 'Отправляем...';
  const data = Object.fromEntries(new FormData(form).entries());
  try{
    const res = await fetch('/api/leads',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const j = await res.json();
    if (j.ok){ statusEl.textContent='Готово!'; form.reset(); }
    else { statusEl.textContent='Ошибка. Попробуйте позже.'; }
  }catch(err){ statusEl.textContent='Ошибка сети.'; }
});
