// The five built-in views, compiled as a consumer's view file is:
// each initializes with no arguments and reads its theme from the
// environment's color scheme. They draw shapes only, with no text
// metrics to vary, and fill their frame with the surface color, so
// every pixel of a render is the view's own.

import SwiftUI

private func rgb(_ r: Double, _ g: Double, _ b: Double) -> Color {
    Color(red: r, green: g, blue: b)
}

private func surface(_ dark: Bool) -> Color {
    dark ? rgb(0.06, 0.07, 0.10) : rgb(0.95, 0.96, 0.98)
}

private extension View {
    // The padded box, centered in a frame of the same surface.
    func onSurface(_ dark: Bool) -> some View {
        padding(12)
            .background(surface(dark))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(surface(dark))
    }
}

struct PaletteView: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let dark = scheme == .dark
        HStack(spacing: 10) {
            RoundedRectangle(cornerRadius: 6)
                .fill(rgb(0.85, 0.25, 0.25)).frame(width: 34, height: 34)
            RoundedRectangle(cornerRadius: 6)
                .fill(rgb(0.20, 0.45, 0.85)).frame(width: 34, height: 34)
            RoundedRectangle(cornerRadius: 6)
                .fill(rgb(0.25, 0.75, 0.40)).frame(width: 34, height: 34)
            RoundedRectangle(cornerRadius: 6)
                .fill(dark ? rgb(0.95, 0.80, 0.30) : rgb(0.95, 0.65, 0.10))
                .frame(width: 34, height: 34)
        }
        .onSurface(dark)
    }
}

struct StripView: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let dark = scheme == .dark
        VStack(spacing: 10) {
            RoundedRectangle(cornerRadius: 4)
                .fill(dark ? rgb(0.45, 0.72, 1.00) : rgb(0.13, 0.47, 0.90))
                .frame(width: 176, height: 22)
            RoundedRectangle(cornerRadius: 4)
                .fill(dark ? rgb(0.30, 0.38, 0.50) : rgb(0.70, 0.75, 0.82))
                .frame(width: 120, height: 22)
            RoundedRectangle(cornerRadius: 4)
                .fill(dark ? rgb(0.20, 0.55, 0.40) : rgb(0.40, 0.70, 0.50))
                .frame(width: 80, height: 22)
        }
        .onSurface(dark)
    }
}

struct CardView: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let dark = scheme == .dark
        VStack(spacing: 10) {
            RoundedRectangle(cornerRadius: 12)
                .fill(dark ? rgb(0.15, 0.20, 0.28) : rgb(1.00, 1.00, 1.00))
                .frame(width: 150, height: 52)
            HStack(spacing: 8) {
                Circle()
                    .fill(dark ? rgb(0.45, 0.72, 1.00) : rgb(0.13, 0.47, 0.90))
                    .frame(width: 18, height: 18)
                RoundedRectangle(cornerRadius: 4)
                    .fill(dark ? rgb(0.35, 0.42, 0.55) : rgb(0.60, 0.65, 0.72))
                    .frame(width: 90, height: 14)
            }
        }
        .onSurface(dark)
    }
}

struct DetailView: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let dark = scheme == .dark
        VStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 4)
                .fill(dark ? rgb(0.45, 0.72, 1.00) : rgb(0.13, 0.47, 0.90))
                .frame(width: 150, height: 16)
            RoundedRectangle(cornerRadius: 4)
                .fill(dark ? rgb(0.30, 0.38, 0.50) : rgb(0.70, 0.75, 0.82))
                .frame(width: 170, height: 10)
            RoundedRectangle(cornerRadius: 4)
                .fill(dark ? rgb(0.30, 0.38, 0.50) : rgb(0.70, 0.75, 0.82))
                .frame(width: 140, height: 10)
            Circle()
                .fill(dark ? rgb(0.90, 0.45, 0.45) : rgb(0.80, 0.25, 0.25))
                .frame(width: 22, height: 22)
        }
        .onSurface(dark)
    }
}

struct ToastView: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let dark = scheme == .dark
        VStack(spacing: 10) {
            Capsule()
                .fill(dark ? rgb(0.20, 0.28, 0.38) : rgb(0.20, 0.25, 0.32))
                .frame(width: 150, height: 34)
            HStack(spacing: 6) {
                Circle()
                    .fill(rgb(0.30, 0.80, 0.45))
                    .frame(width: 12, height: 12)
                RoundedRectangle(cornerRadius: 3)
                    .fill(dark ? rgb(0.85, 0.90, 0.95) : rgb(1.00, 1.00, 1.00))
                    .frame(width: 70, height: 10)
            }
        }
        .onSurface(dark)
    }
}
