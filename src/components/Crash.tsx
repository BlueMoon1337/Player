import { Component, type ReactNode } from 'react'
import { engine } from '../App'

/**
 * If the window fails to draw (a bug), it says so instead of going blank: the audio carries on
 * (the engine isn't part of the page), so it can still be stopped here, and Player reloaded.
 */
export class CrashScreen extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    console.error('Player stopped drawing:', error)
    // Space still plays and stops, as it does in the window.
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || e.repeat) return
      e.preventDefault()
      engine.toggle()
    })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="crash" role="alert">
        <h2>Player hit a problem</h2>
        <p>Playback keeps going until you stop it. Reload Player to carry on; your songs and setlists are saved.</p>
        <pre>{error.message}</pre>
        <div className="crash-actions">
          <button onClick={() => engine.pause()}>Stop Playback</button>
          <button className="primary" onClick={() => location.reload()}>
            Reload Player
          </button>
        </div>
      </div>
    )
  }
}
