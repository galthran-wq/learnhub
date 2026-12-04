import SwiftUI

/// Snapshot of a reader's annotations, bookmarks and table of contents for the list popover.
@MainActor
final class ReaderListModel: ObservableObject {
    struct Item: Identifiable {
        let id: String
        let page: Int
        let quote: String
        let comment: String?
        let color: String
        let isAI: Bool
        let hasNote: Bool
    }
    let items: [Item]
    let bookmarks: [Int]
    let toc: [TocEntry]
    let title: String

    init(reader r: ReaderViewController) {
        items = r.annotations.items.map {
            Item(id: $0.id, page: $0.page, quote: $0.quote, comment: $0.comment, color: $0.color, isAI: $0.isAI, hasNote: $0.note != nil)
        }.sorted { ($0.page, $0.id) < ($1.page, $1.id) }
        bookmarks = r.bookmarks
        toc = r.source.toc ?? []
        title = r.source.displayTitle
    }
}

/// The annotation list (filter by colour and author, tap to jump), bookmarks and contents.
struct ReaderListView: View {
    @ObservedObject var model: ReaderListModel
    let jump: (Int, String?) -> Void
    @State private var tab = 0
    @State private var color = "all"
    @State private var author = "all"

    init(model: ReaderListModel, jump: @escaping (Int, String?) -> Void) {
        self.model = model
        self.jump = jump
    }

    var filtered: [ReaderListModel.Item] {
        model.items.filter { (color == "all" || $0.color == color) && (author == "all" || (author == "ai") == $0.isAI) }
    }

    var body: some View {
        VStack(spacing: 0) {
            Picker("", selection: $tab) {
                Text("Annotations (\(model.items.count))").tag(0)
                Text("Bookmarks").tag(1)
                Text("Contents").tag(2)
            }
            .pickerStyle(.segmented)
            .padding(12)
            switch tab {
            case 0: annotations
            case 1: bookmarks
            default: contents
            }
        }
    }

    private var annotations: some View {
        VStack(spacing: 0) {
            HStack {
                Picker("Colour", selection: $color) {
                    Text("All colours").tag("all")
                    ForEach(["yellow", "green", "blue", "pink"], id: \.self) { Text($0.capitalized).tag($0) }
                }
                Picker("Author", selection: $author) {
                    Text("Everyone").tag("all")
                    Text("Me").tag("you")
                    Text("Tutor").tag("ai")
                }
                Spacer()
            }
            .padding(.horizontal, 12)
            List(filtered) { it in
                Button { jump(it.page, it.quote) } label: {
                    HStack(alignment: .top, spacing: 10) {
                        Circle().fill(Color(ReaderViewController.color(it.color))).frame(width: 10, height: 10).padding(.top, 5)
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text("p. \(it.page)").font(.caption).foregroundStyle(.secondary)
                                if it.isAI { Text("tutor").font(.caption2).padding(.horizontal, 5).background(Color.purple.opacity(0.15)).clipShape(Capsule()) }
                                if it.hasNote { Image(systemName: "note.text").font(.caption2).foregroundStyle(.secondary) }
                            }
                            Text(it.quote).font(.callout).lineLimit(3).foregroundStyle(.primary)
                            if let c = it.comment { Text(c).font(.caption).foregroundStyle(.secondary).lineLimit(3) }
                        }
                    }
                }
                .accessibilityIdentifier("annotationRow-\(it.page)")
            }
            .listStyle(.plain)
            .overlay { if filtered.isEmpty { Text("No annotations yet").foregroundStyle(.secondary) } }
        }
    }

    private var bookmarks: some View {
        List(model.bookmarks, id: \.self) { p in
            Button { jump(p, nil) } label: { Label("Page \(p)", systemImage: "bookmark.fill") }
        }
        .listStyle(.plain)
        .overlay { if model.bookmarks.isEmpty { Text("No bookmarks. ⌘⇧B or the bookmark button adds one.").foregroundStyle(.secondary).padding() } }
    }

    private var contents: some View {
        List(Array(model.toc.enumerated()), id: \.offset) { _, e in
            Button { if let p = e.page { jump(p, nil) } } label: {
                HStack {
                    Text(e.title).padding(.leading, CGFloat(max(0, (e.level ?? 1) - 1)) * 14)
                    Spacer()
                    if let p = e.page { Text("\(p)").foregroundStyle(.secondary) }
                }
            }
            .disabled(e.page == nil)
        }
        .listStyle(.plain)
        .overlay { if model.toc.isEmpty { Text("This book has no contents list").foregroundStyle(.secondary) } }
    }
}
