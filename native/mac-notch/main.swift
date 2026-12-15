import AppKit
import Foundation

struct RectPayload: Codable {
    let left: Double
    let top: Double
    let width: Double
    let height: Double

    enum CodingKeys: String, CodingKey {
        case left = "x"
        case top = "y"
        case width
        case height
    }

    init(_ value: NSRect) {
        left = value.origin.x
        top = value.origin.y
        width = value.size.width
        height = value.size.height
    }
}

struct DisplayPayload: Codable {
    let id: UInt32
    let bounds: RectPayload
    let usable: RectPayload
    let primary: Bool
    let scale: Double
    let notchInset: Double
    let statusBar: Double
    let notched: Bool
    let notch: RectPayload?

    enum CodingKeys: String, CodingKey {
        case id = "displayId"
        case bounds = "frame"
        case usable = "visibleFrame"
        case primary = "isMain"
        case scale = "backingScaleFactor"
        case notchInset = "safeAreaTop"
        case statusBar = "menuBarHeight"
        case notched = "hasNotch"
        case notch = "cutout"
    }
}

struct ScreenLayoutPayload: Codable {
    let version: Int
    let screens: [DisplayPayload]
}

private func notchSpan(for monitor: NSScreen, frame screenFrame: NSRect) -> (Double, NSRect?) {
    guard #available(macOS 12.0, *) else { return (0, nil) }
    let inset = Double(monitor.safeAreaInsets.top)
    guard inset > 0, let leftArea = monitor.auxiliaryTopLeftArea,
        let rightArea = monitor.auxiliaryTopRightArea
    else {
        return (inset, nil)
    }
    let gap = rightArea.minX - leftArea.maxX
    guard gap > 0 else { return (inset, nil) }
    let span = NSRect(
        x: leftArea.maxX,
        y: screenFrame.maxY - inset,
        width: gap,
        height: inset
    )
    return (inset, span)
}

private func describeDisplay(_ monitor: NSScreen) -> DisplayPayload {
    let screenFrame = monitor.frame
    let usableFrame = monitor.visibleFrame
    let rawId = monitor.deviceDescription[NSDeviceDescriptionKey(rawValue: "NSScreenNumber")]
    let identifier = (rawId as? NSNumber)?.uint32Value ?? 0
    let (inset, span) = notchSpan(for: monitor, frame: screenFrame)
    let measuredBar = max(0, Double(screenFrame.maxY - usableFrame.maxY))
    let barHeight = measuredBar > 0 ? measuredBar : max(0, Double(NSStatusBar.system.thickness))
    return DisplayPayload(
        id: identifier,
        bounds: RectPayload(screenFrame),
        usable: RectPayload(usableFrame),
        primary: monitor == NSScreen.main,
        scale: Double(monitor.backingScaleFactor),
        notchInset: inset,
        statusBar: barHeight,
        notched: span != nil,
        notch: span.map(RectPayload.init)
    )
}

@main
struct LayoutTool {
    static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        guard args == ["layout"] else {
            FileHandle.standardError.write(Data("usage: t3-mac-notch layout\n".utf8))
            exit(2)
        }
        let layout = ScreenLayoutPayload(
            version: 1,
            screens: NSScreen.screens.map(describeDisplay)
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        do {
            let encoded = try encoder.encode(layout)
            FileHandle.standardOutput.write(encoded)
            FileHandle.standardOutput.write(Data([0x0A]))
        } catch {
            FileHandle.standardError.write(Data("failed to encode display layout\n".utf8))
            exit(1)
        }
    }
}
