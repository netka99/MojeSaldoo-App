from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("users", "0044_add_user_preference"),
    ]

    operations = [
        migrations.AddField(
            model_name="companyworkflowsettings",
            name="track_crates",
            field=models.BooleanField(
                default=False,
                help_text=(
                    "If True, enable returnable packaging (crates) tracking on WZ documents. "
                    "Shows crates_delivered / crates_returned fields and displays crates balance "
                    "on the customer card. Useful for bakeries and van-selling with physical crates."
                ),
            ),
        ),
    ]
