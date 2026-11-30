package in.buspulse.coochbehar;

import android.os.Bundle;
import com.buspulse.trip.BusTripPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The trip service bridge ("BusTrip"). Registered before super.onCreate, as Capacitor requires for app-local plugins.
        registerPlugin(BusTripPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
