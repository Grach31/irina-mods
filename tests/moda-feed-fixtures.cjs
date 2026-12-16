// Independent GCC v1 examples. Expected display strings are not built with the publisher.
const watches = [
  ['Круглый циферблат', 'Bestwatch', 'bestwatch.ru', 12500, '12 500 ₽'],
  ['Стальной браслет', 'The Cultt', 'thecultt.com', 8100.5, '8 100,50 ₽', 'RUB'],
  ['Часы на кожаном ремешке', 'Bestwatch', 'bestwatch.ru', 9900, '9 900 ₽'],
];
const glasses = [
  ['Тонкая оправа', 'Glasseslit', 'glasseslit.com', 49.95, '49,95 USD', 'USD'],
  ['Овальные очки', 'Glasseslit', 'www.glasseslit.com', 20.1, '20,10 USD', 'USD'],
  ['Оправа из ацетата', 'Glasseslit', 'glasseslit.com', 35.05, '35,05 USD', 'USD'],
];
const cases = {
  watches: ['watches', 'Три варианта наручных часов', watches, '30 500,50 ₽'],
  usd: ['eyewear', 'Оправы в тёплых оттенках', glasses, '105,10 USD'],
  mixed: ['eyewear', 'Три формы оправы', [glasses[0],
    ['Солнцезащитные очки', 'The Cultt', 'thecultt.com', 14990, '14 990 ₽'], glasses[1]], '14 990 ₽ + 70,05 USD'],
};

function feedCard(key, id, hashes) {
  const [category, title, products, total] = cases[key];
  const items = products.map(([name, shop, host, price, , currency], i) => ({
    name, shop, price, ...(currency ? {currency} : {}), url: 'https://' + host + '/product/sample-' + i,
    photo_sha256: hashes[i + 1], product_identity: {product_id: 'sample-' + i},
  }));
  const advice = category === 'watches' ? 'Подберите размер корпуса по ширине запястья.' :
    'Сравните ширину оправы с любимой парой.\n\nПроверьте посадку на переносице.';
  const lines = items.map((item, i) =>
    `• <a href="${item.url}">${item.name} — ${item.shop}</a> — ${products[i][4]}`);
  const text = [`<b>${title}</b>`, '', advice, '', ...lines, '', `<b>Итого ${total}</b>`].join('\n');
  return {id, schema_version: 1, mode: 'private_preview', publication_allowed: false, rights_verified: false,
    cover_sha256: hashes[0], source_archive_sha256: 'a'.repeat(64), text, items, category, title};
}
module.exports = {cases, feedCard};
