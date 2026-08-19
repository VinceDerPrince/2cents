var routes = {
  v: 'index.html',
  w: 'work.html',
  t: 'text.html',
  f: 'food.html'
};

document.addEventListener('keydown', function (event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  var target = routes[event.key.toLowerCase()];
  if (target) location.href = target;
});
