import { Component, useState } from 'react'
import App from './App'

class ErrorBoundary extends Component<{ children: React.ReactNode; onError: (error: unknown) => void }, { hasError: boolean }> {
  constructor(props: { children: React.ReactNode; onError: (error: unknown) => void }) {
    super(props)
    this.state = { hasError: false }
  }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  componentDidCatch(error: unknown) {
    this.props.onError(error)
  }

  render() {
    if (this.state.hasError) return null
    return this.props.children
  }
}

export default function Root() {
  const [key, setKey] = useState(0)

  return (
    <ErrorBoundary
      onError={(error) => {
        // Keep the demo usable: remount the app after an error.
        console.error('App crashed; remounting.', error)
        setTimeout(() => setKey((k) => k + 1), 0)
      }}
    >
      <App key={key} />
    </ErrorBoundary>
  )
}

