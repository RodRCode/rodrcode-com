export class CarrierRegistry {
    plugins = new Map();
    register(plugin) {
        this.plugins.set(plugin.id, plugin);
    }
    get(id) {
        return this.plugins.get(id);
    }
    list() {
        return Array.from(this.plugins.values());
    }
    estimateAll(input, calibrationByCarrier) {
        return this.list().map((p) => p.estimate(input, calibrationByCarrier?.[p.id]));
    }
}
