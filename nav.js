var routes = {};

document.querySelectorAll('a[data-key]').forEach(function (link) {
  routes[link.getAttribute('data-key')] = link.getAttribute('href');
});

document.addEventListener('keydown', function (event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  var target = routes[event.key.toLowerCase()];
  if (target) location.href = target;
});
