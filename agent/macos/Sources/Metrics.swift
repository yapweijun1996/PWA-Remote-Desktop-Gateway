import Darwin
import Foundation
import IOKit

/// One reading of this Mac's load, sent to the gateway (docs/08). Whole numbers only; `nil` means "could not be read" and is
/// sent as JSON null, never as 0. It carries no process names, user names, addresses or serial numbers.
struct HostMetrics {
    /// Percent of all cores together, 0...100, averaged since the previous reading.
    var cpu: Int?
    /// Percent reported by the graphics driver, 0...100, at the moment of the reading.
    var gpu: Int?
    /// App memory + wired + compressed, the same parts Activity Monitor adds up as "Memory Used".
    var memoryUsed: Int64?
    var memoryTotal: Int64?
    /// Data volume: capacity minus what is still available to a normal user. Purgeable space counts as used.
    var diskUsed: Int64?
    var diskTotal: Int64?

    var message: [String: Any] {
        func value(_ number: Int64?) -> Any { number.map { NSNumber(value: $0) } ?? NSNull() }
        return ["t": "metrics", "cpu": value(cpu.map(Int64.init)), "gpu": value(gpu.map(Int64.init)),
                "memUsed": value(memoryUsed), "memTotal": value(memoryTotal), "diskUsed": value(diskUsed), "diskTotal": value(diskTotal)]
    }
}

/// Reads the numbers through system calls; it starts no process and needs no permission. Use from one queue only.
final class MetricsSampler {
    private var ticks: [UInt32] = []
    private let host = mach_host_self()
    deinit { mach_port_deallocate(mach_task_self_, host) }

    /// Forgets the CPU baseline, so the next reading reports CPU as unknown and the one after it covers only the time between.
    func reset() { ticks = [] }

    func sample() -> HostMetrics {
        var metrics = HostMetrics()
        metrics.cpu = cpu()
        metrics.gpu = Self.gpu()
        if let memory = memory() { (metrics.memoryUsed, metrics.memoryTotal) = memory }
        if let disk = Self.disk() { (metrics.diskUsed, metrics.diskTotal) = disk }
        return metrics
    }

    /// The kernel's tick counters are 32 bits per state and wrap, so each difference is taken with wrapping arithmetic.
    private func cpu() -> Int? {
        var info = host_cpu_load_info()
        var count = mach_msg_type_number_t(MemoryLayout<host_cpu_load_info>.stride / MemoryLayout<integer_t>.stride)
        let result = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics(host, HOST_CPU_LOAD_INFO, $0, &count) }
        }
        guard result == KERN_SUCCESS else { ticks = []; return nil }
        let now = [info.cpu_ticks.0, info.cpu_ticks.1, info.cpu_ticks.2, info.cpu_ticks.3]   // user, system, idle, nice
        defer { ticks = now }
        guard ticks.count == 4 else { return nil }
        return Self.busyPercent(from: ticks, to: now)
    }
    static func busyPercent(from: [UInt32], to: [UInt32]) -> Int? {
        let delta = zip(to, from).map { UInt64($0 &- $1) }
        let total = delta.reduce(0, +)
        guard delta.count == 4, total > 0 else { return nil }
        return Int(((total - delta[Int(CPU_STATE_IDLE)]) * 100 + total / 2) / total)
    }

    private func memory() -> (Int64, Int64)? {
        var info = vm_statistics64()
        var count = mach_msg_type_number_t(MemoryLayout<vm_statistics64>.stride / MemoryLayout<integer_t>.stride)
        let result = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics64(host, HOST_VM_INFO64, $0, &count) }
        }
        let total = Int64(clamping: ProcessInfo.processInfo.physicalMemory)
        guard result == KERN_SUCCESS, total > 0 else { return nil }
        let app = max(0, Int64(info.internal_page_count) - Int64(info.purgeable_count))
        let pages = app + Int64(info.wire_count) + Int64(info.compressor_page_count)
        return (min(total, pages * Int64(getpagesize())), total)
    }

    static func disk(_ path: String = "/System/Volumes/Data") -> (Int64, Int64)? {
        var info = statfs()
        guard statfs(path, &info) == 0, info.f_blocks > 0, info.f_bavail <= info.f_blocks else { return nil }
        let block = UInt64(info.f_bsize)
        return (Int64(clamping: (info.f_blocks - info.f_bavail) * block), Int64(clamping: info.f_blocks * block))
    }

    /// The busiest graphics accelerator. The key is not a documented API: when it is missing the answer is unknown.
    static func gpu() -> Int? {
        var iterator: io_iterator_t = 0
        guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &iterator) == KERN_SUCCESS else { return nil }
        defer { IOObjectRelease(iterator) }
        var busiest: Int?
        while case let service = IOIteratorNext(iterator), service != 0 {
            defer { IOObjectRelease(service) }
            guard let statistics = IORegistryEntryCreateCFProperty(service, "PerformanceStatistics" as CFString, kCFAllocatorDefault, 0)?
                    .takeRetainedValue() as? [String: Any],
                  let percent = (statistics["Device Utilization %"] as? NSNumber)?.intValue, (0...100).contains(percent) else { continue }
            busiest = max(busiest ?? 0, percent)
        }
        return busiest
    }
}
