// Line icons share the map's stroke weight. Each path is local and decorative.
const paths={
  lock:'M6 10V7a6 6 0 0 1 12 0v3 M5 10H19Q21 10 21 12V20Q21 22 19 22H5Q3 22 3 20V12Q3 10 5 10Z M12 15v2',
  layers:'M12 3 2 8l10 5 10-5-10-5Z M2 12l10 5 10-5 M2 16l10 5 10-5',
  chart:'M4 3v17h17 M8 15v-4 M13 15V5 M18 15V8',
  server:'M4 4h16v6H4z M4 14h16v6H4z M7 7h1 M7 17h1',
  arrowUp:'M5 19 19 5 M6 5h13v13',
  arrow:'M4 12h16 M14 6l6 6-6 6',
  right:'m9 6 6 6-6 6',
  check:'m4 12 5 5L20 6',
  search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z M16 16l5 5',
  x:'M6 6l12 12M6 18 18 6',
  inbox:'M3 13 7 4h10l4 9v7H3z M3 13h6l1 3h4l1-3h6',
  clock:'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0Z M12 7v5l3 2',
  office:'M5 21V4h10v17 M2 21h20 M15 10h5v11 M8.5 8h3 M8.5 12h3 M8.5 16h3',
  case:'M4 7h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V9q0-2 2-2Z M8 7V5q0-2 2-2h4q2 0 2 2v2 M2 12q10 3 20 0 M12 13v2',
  hour:'M5 3h14M5 21h14M7 3v3c0 3 3 4 5 6-2 2-5 3-5 6v3M17 3v3c0 3-3 4-5 6 2 2 5 3 5 6v3',
  link:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  pulse:'M2 12h5l3-9 4 18 3-9h5',
  refresh:'M3 9a9 9 0 0 1 15-4l3 3 M21 3v5h-5 M21 15a9 9 0 0 1-15 4l-3-3 M3 21v-5h5',
  map:'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16 M15 5v16',
  lab:'M9 3h6M10 3v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3 M7 15h10',
  globe:'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0Z M3 12h18 M12 3q-8 9 0 18 8-9 0-18',
  bell:'M12 3a6 6 0 0 0-6 6v4l-2 4h16l-2-4V9a6 6 0 0 0-6-6M10 21h4',
  db:'M3 6c0-5 18-5 18 0S3 11 3 6v12c0 5 18 5 18 0V6M3 12c0 5 18 5 18 0',
  calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2Z M3 10h18 M8 3v4 M16 3v4',
  info:'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0Z M12 11v5 M12 8h.01',
  bolt:'M13 2 4 14h7l-1 8 10-13h-8z',
  down:'M12 3v12 M6 10l6 6 6-6 M4 16v5h16v-5',
  chevron:'M6 9l6 6 6-6',
  dash:'M5 12h14'
}
export function icon(name){
  const node=document.createElementNS('http://www.w3.org/2000/svg','svg')
  node.setAttribute('viewBox','0 0 24 24')
  node.setAttribute('aria-hidden','true')
  node.setAttribute('class','icon')
  const p=document.createElementNS(node.namespaceURI,'path')
  p.setAttribute('d',paths[name]||paths.dash)
  node.append(p)
  return node
}
