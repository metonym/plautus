// Headless SwiftUI renderer runtime. A generated `main.swift` maps
// view type names to views and hands them to `plautusRun`, which
// reads a JSON manifest of rows (view, theme, size in points,
// background, out path), renders each with ImageRenderer at 2x over
// an opaque background in the row's color scheme, and writes one PNG
// per row, all in one process. ImageRenderer needs no window, no
// hosting controller, no app loop, and no simulator; this file names
// none of them.

import SwiftUI
import CoreGraphics
import ImageIO
import Foundation

struct PlautusRow: Decodable {
    let view: String
    let theme: String
    let width: Double
    let height: Double
    let background: [Double]
    let out: String
}

private func plautusFail(_ message: String) {
    FileHandle.standardError.write(Data("plautus: \(message)\n".utf8))
}

private func plautusWritePng(_ image: CGImage, to path: String) -> Bool {
    let url = URL(fileURLWithPath: path)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else {
        return false
    }
    CGImageDestinationAddImage(dest, image, nil)
    return CGImageDestinationFinalize(dest)
}

@MainActor
private func plautusRender(_ row: PlautusRow, _ view: AnyView) -> String? {
    guard row.theme == "light" || row.theme == "dark" else {
        return "unknown theme \(row.theme)"
    }
    guard row.background.count == 3 else {
        return "background needs 3 channels, got \(row.background.count)"
    }
    let background = Color(
        .sRGB,
        red: row.background[0] / 255,
        green: row.background[1] / 255,
        blue: row.background[2] / 255,
        opacity: 1
    )
    // The background fills the frame behind the view, so every pixel
    // is opaque, as a web page's is.
    let content = view
        .frame(width: row.width, height: row.height)
        .background(background)
        .environment(\.colorScheme, row.theme == "dark" ? .dark : .light)
    let renderer = ImageRenderer(content: content)
    renderer.scale = 2
    renderer.isOpaque = true
    renderer.proposedSize = ProposedViewSize(width: row.width, height: row.height)
    guard let image = renderer.cgImage else { return "no image" }
    guard plautusWritePng(image, to: row.out) else {
        return "could not write \(row.out)"
    }
    print("rendered \(row.view) \(row.theme) \(image.width)x\(image.height) \(row.out)")
    return nil
}

// Reads the manifest from the file the first argument names, or
// from stdin when it is `-` or absent. Returns the exit code: 0 when
// every row rendered, 1 when one failed, 2 on a bad manifest or an
// unknown view; it stops at the first failure.
@MainActor
func plautusRun(_ viewFor: (String) -> AnyView?) -> Int32 {
    let args = CommandLine.arguments
    let data: Data
    if args.count > 1 && args[1] != "-" {
        guard let read = FileManager.default.contents(atPath: args[1]) else {
            plautusFail("no manifest at \(args[1])")
            return 2
        }
        data = read
    } else {
        data = FileHandle.standardInput.readDataToEndOfFile()
    }
    let rows: [PlautusRow]
    do {
        rows = try JSONDecoder().decode([PlautusRow].self, from: data)
    } catch {
        plautusFail("bad manifest: \(error)")
        return 2
    }
    for row in rows {
        guard let view = viewFor(row.view) else {
            plautusFail("unknown view \(row.view)")
            return 2
        }
        if let failure = plautusRender(row, view) {
            plautusFail("\(row.view) \(row.theme): \(failure)")
            return 1
        }
    }
    return 0
}
