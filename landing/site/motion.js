const dialog = document.querySelector('dialog')
const preview = dialog.querySelector('img')
const statusPanel = document.querySelector('#availability')

if (dialog.showModal) {
  for (const link of document.querySelectorAll('.card, .screen, [href="#availability"]')) {
    link.setAttribute('aria-haspopup', 'dialog')
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      const art = link.querySelector('img')
      const viewer = preview.parentElement
      viewer.hidden = !art
      viewer.classList.toggle('wide', link.classList.contains('screen'))
      if (art) {
        preview.src = art.src
        viewer.querySelector('a').href = art.src
        preview.alt = link.dataset.title ? art.alt : ''
      }
      dialog.querySelector('h2').textContent = art ? link.dataset.title || art.alt : statusPanel.querySelector('h2').textContent
      const message = dialog.querySelector('p')
      message.hidden = !!art
      message.textContent = art ? '' : statusPanel.querySelector('p').textContent
      link.focus({preventScroll:true})
      dialog.showModal()
    })
  }
}

const deck = document.querySelector('.deck')
const home = document.querySelector('.home')
const views = document.querySelectorAll('#library .screen')
const controls = document.querySelector('.switch')
const options = controls.querySelectorAll('button')
function selectView(selected) {
  options.forEach((button, index) => {
    button.setAttribute('aria-pressed', String(index === selected))
    views[index].hidden = index !== selected
  })
}
options.forEach((button, index) => button.addEventListener('click', () => selectView(index)))
selectView(0)
controls.hidden = false
const replay = document.querySelector('#replay')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
let timer
let observer

function settle() {
  clearTimeout(timer)
  deck.classList.remove('busy', 'fold')
}

function animate(delay) {
  clearTimeout(timer)
  deck.classList.add('busy', 'fold')
  timer = setTimeout(() => {
    deck.classList.remove('fold')
    timer = setTimeout(settle, 960)
  }, delay)
}

function updateMotion() {
  replay.hidden = reduced.matches
  if (reduced.matches) {
    settle()
    observer?.disconnect()
    home.classList.remove('arrive')
  }
}

replay.addEventListener('click', () => animate(940))
deck.addEventListener('focusin', settle)
reduced.addEventListener('change', updateMotion)
updateMotion()
if (!reduced.matches) {
  animate(480)
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      home.classList.add('arrive')
      observer.disconnect()
    }, {threshold: .12})
    observer.observe(home)
  }
}
