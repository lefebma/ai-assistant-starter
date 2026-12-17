// Applies the saved palette before first paint. The Original palette leaves data-palette unset.
(function () {
  try {
    var p = localStorage.getItem('havn-palette')
    if (p === 'havn2') { p = 'haven'; localStorage.setItem('havn-palette', p) }
    if (p === 'haven') document.documentElement.setAttribute('data-palette', p)
  } catch (e) {}
})()
