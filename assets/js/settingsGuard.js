export const settingsGuard = {
  mounted() {
    this.dirty = false
    this.onInput = () => { this.dirty = true }
    this.onSubmit = () => { this.dirty = false }
    this.onUnload = event => {
      if (!this.dirty) return
      event.preventDefault()
      event.returnValue = ""
    }
    this.onNavigate = event => {
      const link = event.target.closest("a[href]")
      if (!this.dirty || !link || link.origin !== window.location.origin) return
      if (!window.confirm("Discard unsaved settings?")) {
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      this.dirty = false
    }
    this.el.addEventListener("input", this.onInput)
    this.el.addEventListener("change", this.onInput)
    this.el.addEventListener("submit", this.onSubmit)
    this.el.addEventListener("click", this.onNavigate, true)
    window.addEventListener("beforeunload", this.onUnload)
  },
  updated() {
    if (this.el.dataset.unsaved === "true") this.dirty = true
  },
  destroyed() {
    this.el.removeEventListener("input", this.onInput)
    this.el.removeEventListener("change", this.onInput)
    this.el.removeEventListener("submit", this.onSubmit)
    this.el.removeEventListener("click", this.onNavigate, true)
    window.removeEventListener("beforeunload", this.onUnload)
  },
}
